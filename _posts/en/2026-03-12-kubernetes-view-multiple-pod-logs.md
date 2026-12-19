---
layout: post
title: "View Logs from Multiple Kubernetes Pods with kubectl"

description: "Use kubectl logs to inspect a single Pod, a previous container run, or several Pods selected by label; includes streaming and pod-name prefixes."
date: 2026-03-12
last_modified_at: 2026-12-19
categories: [K8S]
tags: [EKS, K8S]
lang: en
---

**The most practical way to view logs from multiple pods is to select the pods of one service with a label selector (for example `-l app={deployment-name}`), then pipe `kubectl get pods -o name` into `xargs` or a shell loop that runs `kubectl logs` for each pod.** For a single pod, use `kubectl logs -n {namespace} {podname} --tail=100`; add `-c` to pick a container in a multi-container pod, and use `--previous` to read the last container's logs when a pod is in `CrashLoopBackOff`. When output from several pods is mixed together, prefix each block with the pod name. To follow several pods at once with `-f`, `xargs` needs `-P` so the commands run in parallel; otherwise it stays stuck on the first pod. `kubectl logs` itself also accepts `-l` and `--prefix`, which prints logs from multiple pods and labels each line with its source. [kubectl logs](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)

When debugging in Kubernetes, checking pod logs is one of the most common tasks. If a service has multiple pods (for example, replicas created by a Deployment), you may need to view logs from multiple pods at once.

The sections below cover basic single-pod usage, viewing multiple pods at once, scoping to one Deployment with labels, and adding pod names and real-time streaming.

---

## 1. Basic Usage

### View Logs from a Single Pod

The most basic command:

```bash
kubectl logs -n {namespace} {podname} --tail=100
```

Example:

```bash
kubectl logs -n prod api-server-7c8f6d9d8f-abcde --tail=100
```

### Stream Logs Continuously

```bash
kubectl logs -n {namespace} {podname} -f
```

### View Logs from Multi-Container Pods

If a pod contains multiple containers:

```bash
kubectl logs -n {namespace} {podname} -c {container-name}
```

### View Logs from the Previous Crashed Container

Very useful when a pod is in `CrashLoopBackOff`:

```bash
kubectl logs -n {namespace} {podname} --previous
```

## 2. View Logs from Multiple Pods at Once

If a Deployment has multiple replicas, you can combine `kubectl get pods` with `xargs` or a shell loop.

### Method 1: Use xargs

```bash
kubectl get pods -n {namespace} -o name \
| xargs -I {} kubectl logs -n {namespace} {} --tail=100
```

- Flow:
  - List all pods first
  - Run `kubectl logs` one by one

- The pod list from `kubectl get pods -o name` looks like:

```
pod/api-123
pod/api-456
pod/api-789
```

### Method 2: Use a Shell Loop

Some people find this easier to read:

```bash
for p in $(kubectl get pods -n {namespace} -o name); do
  kubectl logs -n {namespace} $p --tail=100
done
```

## 3. Filter Pods by a Specific Deployment

In practice, you usually inspect one service instead of the entire namespace.

The most common way is using a label selector.

```bash
kubectl get pods -n {namespace} -l app={deployment-name} -o name \
| xargs -I {} kubectl logs -n {namespace} {} --tail=100
```

This assumes your Deployment uses labels like:

```bash
app=my-service
```

## 4. Prefix Logs with Pod Names

When logs from multiple pods are mixed together, add pod-name markers:

```bash
kubectl get pods -n {namespace} -l app={deployment-name} -o name \
| xargs -I {} sh -c 'echo "===== {} ====="; kubectl logs -n {namespace} {} --tail=100'
```

Output becomes:

```bash
===== pod/api-7c8f6d9d8f-abcde =====
log line 1
log line 2

===== pod/api-7c8f6d9d8f-fghij =====
log line 1
log line 2
```

This makes it clear which pod each log block comes from.

## 5. Follow Logs from Multiple Pods in Real Time

If you need real-time streaming:

```bash
kubectl get pods -n {namespace} -l app={deployment-name} -o name \
| xargs -P 10 -I {} sh -c 'kubectl logs -n {namespace} -f {} | sed "s/^/[{}] /"'
```

`-f` keeps running and never exits, while `xargs` runs one command at a time by default. Use `-P` to set the number of parallel processes (at least the number of pods); otherwise you only see logs from the first pod.

Output will look like:

```bash
[pod/api-xxx] server started
[pod/api-yyy] connection opened
```

You can also let `kubectl logs` select pods by label directly and use `--prefix` to mark the source:

```bash
kubectl logs -n {namespace} -l app={deployment-name} -f --prefix --max-log-requests=10
```

`--max-log-requests` defaults to 5, so raise it when there are more pods.

## 6. Check Deployment Labels

If you are not sure which labels are used by the Deployment, check first:

```bash
kubectl get deploy {deployment-name} -n {namespace} --show-labels
```

Or:

```bash
kubectl get pods -n {namespace} --show-labels
```

After identifying the correct label selector, apply it to `kubectl get pods -l`.

## 7. Summary

Common Kubernetes log inspection patterns:

- View logs from a single pod
- Use `--tail` to limit output lines
- Use `-f` to stream logs in real time
- Use `kubectl get pods + xargs` to inspect multiple pods at once
- Use label selectors to scope logs to one Deployment
