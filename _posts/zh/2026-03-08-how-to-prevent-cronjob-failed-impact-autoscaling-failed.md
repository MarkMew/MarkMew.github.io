---
layout: post
title: "EKS CronJob 失敗拖垮節點擴展？用三個設定防止 Pod 堆積"
description: "EKS 備份 CronJob 執行失敗，同時遇到節點擴展延遲時，先比對 Job 錯誤、Pending Pod 事件與自動擴展器日誌，再用 concurrencyPolicy、backoffLimit、activeDeadlineSeconds 與 ResourceQuota 防止失敗的 Pod 拖垮叢集。"
author: Mark_Mew
category: K8S
tags: [EKS, K8S]
keywords: [EKS CronJob 失敗, CronJob Pod 堆積, concurrencyPolicy Forbid, backoffLimit, activeDeadlineSeconds, Worker Node 自動擴展失敗, Cluster Autoscaler Pending Pod]
lang: zh-TW
date: 2026-3-8
last_modified_at: 2026-12-19
---

**CronJob 失敗會拖垮 Worker Node 擴展，通常是因為失敗或卡住的 Job 沒有上限：舊的還沒結束，新的又照排程建立，Pod 持續堆積並占用資源。** 預防方式是在 CronJob 加上三個設定：`concurrencyPolicy: Forbid` 禁止重疊執行、`backoffLimit` 限制重試次數、`activeDeadlineSeconds` 限制單次執行時間；再用 Namespace 的 ResourceQuota 限制總用量，讓一個設定錯誤的 CronJob 無法吃掉整個叢集。[Kubernetes CronJob 文件](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)

這篇記錄維運 EKS 時遇到的情況：一個資料庫備份 CronJob 大量失敗，同時新的 Deployment 一直排不進節點，自動擴展也追不上。

## 問題 CronJob 長什麼樣子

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

這份設定每 10 分鐘執行一次，但沒有任何限制：

- `concurrencyPolicy` 預設是 `Allow`，上一個 Job 還在跑或還在重試，下一個照樣建立。
- 沒有 `activeDeadlineSeconds`，卡住的 Job（例如 `pg_dump` 連不上資料庫一直等待）不會自己結束。
- `backoffLimit` 預設是 6，加上 `restartPolicy: OnFailure`，錯誤的程式會反覆重啟一段時間才放棄。

結果是每小時最多多出 6 個不會結束的 Pod。它們占用的 requests 讓排程器認為資源不足，Cluster Autoscaler 或 Karpenter 持續加節點；碰到節點上限後，其他正常的 Deployment 就只能 Pending。

把自動擴展上限調高可以暫時緩解，但等於讓一個設定錯誤的 CronJob 直接增加維運成本，治標不治本。

## 先確認是不是 CronJob 造成的

1. 看 Job 狀態，確認是否有大量失敗或長時間執行中的 Job：

   ```bash
   kubectl get jobs -n operating --sort-by=.metadata.creationTimestamp
   ```

2. 找出 Pending 的 Pod，並查看排不進去的原因：

   ```bash
   kubectl get pods -A --field-selector=status.phase=Pending
   kubectl describe pod <pending-pod> -n <namespace>
   ```

   Events 若出現 `Insufficient cpu`、`Insufficient memory`，代表節點資源被占滿。

3. 依時間排序事件，對照 CronJob 建立 Pod 的頻率：

   ```bash
   kubectl get events -n operating --sort-by=.lastTimestamp
   ```

4. 查看自動擴展器是否已經碰到上限。以 Cluster Autoscaler 為例：

   ```bash
   kubectl -n kube-system logs deploy/cluster-autoscaler | grep -iE "max|scale"
   ```

## 修正方式：替 CronJob 加上限制

**1. 禁止重疊執行**

上一次還沒結束時，跳過這次排程，避免失敗的 Pod 越疊越多。

```yaml
spec:
  concurrencyPolicy: Forbid
```

**2. 限制重試次數與執行時間**

程式本身有錯時，重試只會一直失敗，直到程式修正為止，所以要設上限。

```yaml
spec:
  jobTemplate:
    spec:
      backoffLimit: 2 # 失敗兩次就放棄
      activeDeadlineSeconds: 600 # 不論成功或失敗，超過十分鐘就終止
```

**3. 只保留少量歷史紀錄（非必要）**

Log 最終會轉發到 Log Server，叢集內只需保留最近幾筆。

```yaml
spec:
  failedJobsHistoryLimit: 1
  successfulJobsHistoryLimit: 3
```

全部加上後如下：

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
      activeDeadlineSeconds: 600 # 不論成功或失敗，超過十分鐘就終止
      backoffLimit: 2 # 失敗兩次就放棄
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

> 在 Container 執行時才 `apk add --no-cache aws-cli` 不是好做法，每次執行都要重新下載，也可能因為套件來源失敗而讓備份失敗。至少移到 initContainer，最好是自己打包一份已裝好工具的 Image。
{: .prompt-warning}

## 再加一層保護：Namespace ResourceQuota

CronJob 的設定只能管住自己。為放排程工作的 Namespace 設定 ResourceQuota，即使之後有人寫出另一個錯誤的 CronJob，能占用的資源也有上限，不會觸發整個叢集一路擴展。[Kubernetes ResourceQuota 文件](https://kubernetes.io/docs/concepts/policy/resource-quotas/)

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

數值請依實際工作量調整。超過配額時，新的 Pod 會直接建立失敗，而不是 Pending 等待擴展，問題也比較容易被發現。

## 上線前的檢查

根本解法還是修正有錯的程式。上線前可以先用這些方式擋下明顯的設定錯誤：

* 語法與 Schema 驗證：

  ```bash
  kubeconform -summary -strict my-cronjob.yaml
  ```

* 用 kube-score 或 KubeLinter 做靜態分析，檢查是否缺少資源限制等常見問題。
* 用 Server 端 Dry Run 確認 API Server 會接受這份設定：

  ```bash
  kubectl apply -f my-cronjob.yaml --dry-run=server
  ```

## 結論

- CronJob 拖垮節點擴展的關鍵，是失敗或卡住的 Job 沒有上限，Pod 持續堆積。
- 每個 CronJob 都應該設定 `concurrencyPolicy: Forbid`（或 `Replace`）、`backoffLimit` 與 `activeDeadlineSeconds`。
- 用 Namespace ResourceQuota 限制排程工作的總用量，避免單一錯誤影響整個叢集。
- 調高自動擴展上限只會讓錯誤更花錢；先從 Job 狀態、Pending 事件與擴展器 log 確認原因。

## 參考資料

1. [Kubernetes CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)
2. [Kubernetes Jobs：Pod backoff failure policy 與 activeDeadlineSeconds](https://kubernetes.io/docs/concepts/workloads/controllers/job/)
3. [Kubernetes Resource Quotas](https://kubernetes.io/docs/concepts/policy/resource-quotas/)
