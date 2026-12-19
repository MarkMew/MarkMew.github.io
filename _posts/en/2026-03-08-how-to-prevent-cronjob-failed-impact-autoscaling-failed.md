---
layout: post
title: "EKS CronJob Failures Blocking Node Scaling? Stop the Pod Pile-Up"
seo_title: "Stop EKS CronJob Failures from Blocking Node Scaling"
description: "When a failing EKS backup CronJob coincides with slow node scaling, check Job failures, Pending Pod events, and autoscaler logs, then use concurrencyPolicy, backoffLimit, activeDeadlineSeconds, and a ResourceQuota to keep failed Pods from taking down the cluster."
author: Mark_Mew
category: K8S
tags: [EKS, K8S]
keywords: [EKS CronJob failure, CronJob Pods piling up, concurrencyPolicy Forbid, backoffLimit, activeDeadlineSeconds, EKS node autoscaling failed, Cluster Autoscaler Pending Pods]
date: 2026-3-8
last_modified_at: 2026-12-19
lang: en
---

**A failing CronJob usually blocks node scaling because nothing limits failed or stuck Jobs: the old run never finishes, the schedule keeps creating new ones, and Pods pile up and hold on to resources.** To prevent this, add three settings to the CronJob: `concurrencyPolicy: Forbid` to stop overlapping runs, `backoffLimit` to cap retries, and `activeDeadlineSeconds` to cap how long a single run can take. Then put a ResourceQuota on the namespace so one misconfigured CronJob cannot consume the whole cluster. [Kubernetes CronJob documentation](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)

This post is based on something I ran into while operating EKS: a database backup CronJob kept failing, new Deployments could not be scheduled onto any node, and autoscaling could not keep up.

## What the problematic CronJob looked like

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: database-backup
  namespace: operating
spec:
  schedule: "*/10 * * * *"
  jobTemplate:
    spec:
      template:
        spec:
          serviceAccountName: database-backup-sa
          containers:
            - name: database-backup
              image: postgres:17-alpine
              imagePullPolicy: IfNotPresent
              command:
              - /bin/sh
              - -c
              - |
                export HOST=$(cat /mnt/secrets-store/db-host)
                export PORT=$(cat /mnt/secrets-store/db-port)
                export USERNAME=$(cat /mnt/secrets-store/db-user)
                export PASSWORD=$(cat /mnt/secrets-store/db-password)
                DATABASE="dummy-biz"
                apk add --no-cache aws-cli
                BACKUP_FILE="/tmp/database-backup_$(date +%Y%m%d_%H%M%S).sql"
                PGPASSWORD=$PASSWORD pg_dump -h $HOST -p $PORT -U $USERNAME -d $DATABASE -f $BACKUP_FILE
                aws s3 cp $BACKUP_FILE s3://database-backup/staging/
              resources:
                limits:
                  cpu: "100m"
                  memory: "512Mi"
                requests:
                  cpu: "50m"
                  memory: "64Mi"
              volumeMounts:
              - name: secrets-store
                mountPath: /mnt/secrets-store
                readOnly: true
          volumes:
          - name: secrets-store
            csi:
              driver: secrets-store.csi.k8s.io
              readOnly: true
              volumeAttributes:
                secretProviderClass: database-secret
          restartPolicy: OnFailure
```

This CronJob runs every 10 minutes with no limits at all:

- `concurrencyPolicy` defaults to `Allow`, so a new Job is created even while the previous one is still running or retrying.
- There is no `activeDeadlineSeconds`, so a stuck Job (for example, `pg_dump` waiting on a database it cannot reach) never ends on its own.
- `backoffLimit` defaults to 6. Combined with `restartPolicy: OnFailure`, a broken program keeps restarting for quite a while before Kubernetes gives up.

The result is up to six extra Pods per hour that never finish. Their resource requests make the scheduler believe the cluster is out of capacity, so Cluster Autoscaler or Karpenter keeps adding nodes. Once the node group hits its maximum, healthy Deployments are left Pending.

Raising the autoscaling limit buys some time, but it just lets one misconfigured CronJob drive up your bill. It treats the symptom, not the cause.

## First, confirm the CronJob is the cause

1. Check Job status for a large number of failed or long-running Jobs:

   ```bash
   kubectl get jobs -n operating --sort-by=.metadata.creationTimestamp
   ```

2. Find Pending Pods and see why they cannot be scheduled:

   ```bash
   kubectl get pods -A --field-selector=status.phase=Pending
   kubectl describe pod <pending-pod> -n <namespace>
   ```

   If the events show `Insufficient cpu` or `Insufficient memory`, the nodes are full.

3. Sort events by time and compare them with how often the CronJob creates Pods:

   ```bash
   kubectl get events -n operating --sort-by=.lastTimestamp
   ```

4. Check whether the autoscaler has already hit its limit. For Cluster Autoscaler:

   ```bash
   kubectl -n kube-system logs deploy/cluster-autoscaler | grep -iE "max|scale"
   ```

## The fix: put limits on the CronJob

**1. Forbid overlapping runs**

If the previous run has not finished, skip this one so failed Pods do not stack up.

```yaml
spec:
  concurrencyPolicy: Forbid
```

**2. Cap retries and run time**

If the program itself is broken, retrying will keep failing until the code is fixed, so set an upper bound.

```yaml
spec:
  jobTemplate:
    spec:
      backoffLimit: 2 # give up after two failures
      activeDeadlineSeconds: 600 # terminate after ten minutes, success or not
```

**3. Keep only a few history records (optional)**

Logs are shipped to a log server anyway, so the cluster only needs the most recent few runs.

```yaml
spec:
  failedJobsHistoryLimit: 1
  successfulJobsHistoryLimit: 3
```

With everything applied:

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: database-backup
  namespace: operating
spec:
  schedule: "*/10 * * * *"
  concurrencyPolicy: Forbid
  failedJobsHistoryLimit: 1
  successfulJobsHistoryLimit: 3
  jobTemplate:
    spec:
      activeDeadlineSeconds: 600 # terminate after ten minutes, success or not
      backoffLimit: 2 # give up after two failures
      template:
        spec:
          serviceAccountName: database-backup-sa
          containers:
            - name: database-backup
              image: postgres:17-alpine
              imagePullPolicy: IfNotPresent
              command:
              - /bin/sh
              - -c
              - |
                export HOST=$(cat /mnt/secrets-store/db-host)
                export PORT=$(cat /mnt/secrets-store/db-port)
                export USERNAME=$(cat /mnt/secrets-store/db-user)
                export PASSWORD=$(cat /mnt/secrets-store/db-password)
                DATABASE="dummy-biz"
                apk add --no-cache aws-cli
                BACKUP_FILE="/tmp/database-backup_$(date +%Y%m%d_%H%M%S).sql"
                PGPASSWORD=$PASSWORD pg_dump -h $HOST -p $PORT -U $USERNAME -d $DATABASE -f $BACKUP_FILE
                aws s3 cp $BACKUP_FILE s3://database-backup/staging/
              resources:
                limits:
                  cpu: "100m"
                  memory: "512Mi"
                requests:
                  cpu: "50m"
                  memory: "64Mi"
              volumeMounts:
              - name: secrets-store
                mountPath: /mnt/secrets-store
                readOnly: true
          volumes:
          - name: secrets-store
            csi:
              driver: secrets-store.csi.k8s.io
              readOnly: true
              volumeAttributes:
                secretProviderClass: database-secret
          restartPolicy: OnFailure
```

> Running `apk add --no-cache aws-cli` inside the container at runtime is not a good idea: every run downloads the package again, and a package mirror outage can make the backup fail. At minimum, move it to an initContainer. Better yet, build your own image with the tools preinstalled.
{: .prompt-warning}

## Another layer of protection: a namespace ResourceQuota

CronJob settings only protect against that one CronJob. Putting a ResourceQuota on the namespace that holds scheduled jobs caps what any future misconfigured CronJob can consume, so it cannot trigger cluster-wide scale-out. [Kubernetes ResourceQuota documentation](https://kubernetes.io/docs/concepts/policy/resource-quotas/)

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: operating-quota
  namespace: operating
spec:
  hard:
    pods: "10"
    requests.cpu: "1"
    requests.memory: 2Gi
```

Adjust the values to your actual workload. When the quota is exceeded, new Pods fail to be created instead of sitting in Pending waiting for scale-out, which also makes the problem easier to spot.

## Pre-deployment checks

The real fix is still repairing the broken program. Before deploying, these checks catch obvious configuration mistakes:

* Syntax and schema validation:

  ```bash
  kubeconform -summary -strict my-cronjob.yaml
  ```

* Static analysis with kube-score or KubeLinter to catch common issues such as missing resource limits.
* A server-side dry run to confirm the API server accepts the manifest:

  ```bash
  kubectl apply -f my-cronjob.yaml --dry-run=server
  ```

## Conclusion

- A CronJob blocks node scaling when nothing limits failed or stuck Jobs and Pods keep piling up.
- Every CronJob should set `concurrencyPolicy: Forbid` (or `Replace`), `backoffLimit`, and `activeDeadlineSeconds`.
- Use a namespace ResourceQuota to cap scheduled workloads so a single mistake cannot affect the whole cluster.
- Raising the autoscaling limit only makes the mistake more expensive. Start with Job status, Pending events, and autoscaler logs to confirm the cause.

## References

1. [Kubernetes CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)
2. [Kubernetes Jobs: Pod backoff failure policy and activeDeadlineSeconds](https://kubernetes.io/docs/concepts/workloads/controllers/job/)
3. [Kubernetes Resource Quotas](https://kubernetes.io/docs/concepts/policy/resource-quotas/)
