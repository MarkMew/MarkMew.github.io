---
layout: post
title: "Kubernetes Pod Logs 教學：快速查看多個 Pod Logs（kubectl 實戰）"
description: "用 kubectl logs 查看單一 Pod、容器上次執行紀錄，以及依標籤選取的多個 Pod 日誌，包含持續追蹤與顯示 Pod 名稱的範例。"
date: 2026-03-12
last_modified_at: 2026-12-19
categories: [K8S]
tags: [EKS, K8S]
---

**要一次查看多個 Pod 的 logs，最實用的做法是用 label selector（例如 `-l app={deployment-name}`）篩出同一個服務的 Pod，再用 `kubectl get pods -o name` 搭配 `xargs` 或 shell loop 逐一執行 `kubectl logs`。** 單一 Pod 用 `kubectl logs -n {namespace} {podname} --tail=100`；Pod 有多個 container 時加 `-c` 指定；遇到 CrashLoopBackOff 則用 `--previous` 查看上一個 container 的 logs。多個 Pod 的輸出混在一起時，建議在每段 logs 前標示 Pod 名稱；若要用 `-f` 同時即時追蹤多個 Pod，`xargs` 必須加上 `-P` 讓指令並行執行，否則只會停在第一個 Pod。`kubectl logs` 本身也支援 `-l` 與 `--prefix`，可以直接輸出多個 Pod 的 logs 並標示來源。[kubectl logs](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)

在 Kubernetes 除錯時，查看 Pod logs 是最常做的事情之一。如果服務有多個 Pod（例如 Deployment 產生的 replicas），有時會需要一次查看多個 Pod 的 logs。

以下依序說明單一 Pod 的基本用法、一次查看多個 Pod、用 label 限縮到特定 Deployment，以及標示 Pod 名稱與即時追蹤的寫法。

---

## 1. 基本用法

### 查看單一 Pod 的 Logs

最基本的指令：

```bash
kubectl logs -n {namespace} {podname} --tail=100
```

例如：

```bash
kubectl logs -n prod api-server-7c8f6d9d8f-abcde --tail=100
```

### 持續追蹤 Logs

```bash
kubectl logs -n {namespace} {podname} -f
```

### 查看多 Container Pod

如果 Pod 裡有多個 container：

```bash
kubectl logs -n {namespace} {podname} -c {container-name}
```

### 查看上一個 Crash 的 Container

當 Pod 出現 CrashLoopBackOff 時很有用：

```bash
kubectl logs -n {namespace} {podname} --previous
```

## 2. 一次查看多個 Pod Logs

如果 Deployment 有多個 replicas，可以透過 kubectl get pods 搭配 xargs 或 shell loop。

### 方法一：使用 xargs

```bash
kubectl get pods -n {namespace} -o name \
| xargs -I {} kubectl logs -n {namespace} {} --tail=100
```

- 流程：
  - 先列出所有 Pod
  - 逐一執行 `kubectl logs`

- 其中 `kubectl get pods -o name` 列出的 Pod 類似：

```
pod/api-123
pod/api-456
pod/api-789
```

### 方法二：使用 Shell Loop

有些人會覺得這種方式比較好閱讀：

```bash
for p in $(kubectl get pods -n {namespace} -o name); do
  kubectl logs -n {namespace} $p --tail=100
done
```

## 3. 只抓某個 Deployment 的 Pods

實務上通常只會看某個服務，而不是整個 namespace。

最常見的方法是使用 label selector。

```bash
kubectl get pods -n {namespace} -l app={deployment-name} -o name \
| xargs -I {} kubectl logs -n {namespace} {} --tail=100
```

前提是 Deployment 使用類似以下 label：

```bash
app=my-service
```

## 4. 在 Logs 中標示 Pod Name

當多個 Pod logs 混在一起時，建議加上 Pod 標示：

```bash
kubectl get pods -n {namespace} -l app={deployment-name} -o name \
| xargs -I {} sh -c 'echo "===== {} ====="; kubectl logs -n {namespace} {} --tail=100'
```

輸出會變成：

```bash
===== pod/api-7c8f6d9d8f-abcde =====
log line 1
log line 2

===== pod/api-7c8f6d9d8f-fghij =====
log line 1
log line 2
```

這樣可以清楚知道每段 log 來自哪個 Pod。

## 5. 同時追蹤多個 Pod Logs

如果需要即時追蹤：

```bash
kubectl get pods -n {namespace} -l app={deployment-name} -o name \
| xargs -P 10 -I {} sh -c 'kubectl logs -n {namespace} -f {} | sed "s/^/[{}] /"'
```

`-f` 會持續執行不會結束，而 `xargs` 預設一次只跑一個指令，所以要用 `-P` 指定並行數量（至少要等於 Pod 數），否則只會看到第一個 Pod 的 logs。

輸出會像：

```bash
[pod/api-xxx] server started
[pod/api-yyy] connection opened
```

也可以直接讓 `kubectl logs` 依 label 選取 Pod，並用 `--prefix` 標示來源：

```bash
kubectl logs -n {namespace} -l app={deployment-name} -f --prefix --max-log-requests=10
```

`--max-log-requests` 預設為 5，Pod 數超過時要調高。

## 6. 查看 Deployment 使用的 Labels

如果不確定 Deployment 的 label，可以先查：

```bash
kubectl get deploy {deployment-name} -n {namespace} --show-labels
```

或：

```bash
kubectl get pods -n {namespace} --show-labels
```

找到對應的 label selector 後，再套用到 `kubectl get pods -l`。

## 7. 小結

常見的 Kubernetes logs 使用方式：

- 查看單一 Pod logs
- 使用 `--tail` 限制輸出行數
- 使用 `-f` 即時追蹤 logs
- 透過 `kubectl get pods + xargs` 一次查看多個 Pods
- 使用 label selector 限縮到某個 Deployment
