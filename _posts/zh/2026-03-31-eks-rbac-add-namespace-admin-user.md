---
layout: post
title: "AWS EKS RBAC 教學：為特定 Namespace 新增 Admin 使用者"
description: "本文示範如何在 AWS EKS 中為特定 Namespace 新增 Admin 使用者，從 IAM Policy、Access Entry 到 Role、RoleBinding 與 ClusterRole 設定一次說明，並比較 EKS Access Policy 的做法。"
author: Mark_Mew
date: 2026-03-31
last_modified_at: 2026-12-19
categories: [K8S]
tags: [EKS, K8S, RBAC, IAM]
keywords: [AWS EKS RBAC, EKS namespace admin, Kubernetes RBAC, EKS Access Entry, EKS Access Policy, AmazonEKSAdminPolicy, IAM User, RoleBinding, ClusterRoleBinding]
lang: zh-TW
---

**要讓一個 IAM 使用者只能管理 EKS 裡的特定 Namespace，需要做三件事：用 EKS Access Entry 把 IAM 身分對應到 Kubernetes 的使用者或群組、在該 Namespace 建立 Role 與 RoleBinding 授予完整操作權限，再用 ClusterRole 補上列出節點、Namespace 這類 Cluster 層級的唯讀權限。** 只給 Role 不夠，因為很多 `kubectl` 操作會查詢 Cluster 層級的資源。[Amazon EKS Access Entry 文件](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)

若不需要自訂權限細節，也可以直接把 AWS 內建的 `AmazonEKSAdminPolicy` 以 Namespace 範圍關聯到 Access Entry，不必自己寫 RBAC YAML，做法放在文末的[另一種做法](#另一種做法使用-eks-access-policy)。

本篇以在 `demo` namespace 下建立一個 admin 使用者為例，完整說明從 IAM 到 RBAC 的設定流程。

---

## 流程概覽

1. 建立 IAM User 並附加最小權限 Policy
2. 在 EKS 中建立 Access Entry，將 IAM User 對應至 K8S 身份
3. 建立 Namespace Role 與 RoleBinding
4. 建立 ClusterRole 與 ClusterRoleBinding（提供最小 Cluster 層級權限）
5. 設定 kubeconfig 並驗證

---

## 步驟一：建立 IAM Policy

建立一個 IAM Policy，允許使用者呼叫 `eks:DescribeCluster`，這是執行 `aws eks update-kubeconfig` 時所需的最低權限：

```json
{
    "Statement": [
        {
            "Action": "eks:DescribeCluster",
            "Effect": "Allow",
            "Resource": [
                "arn:aws:eks:ap-northeast-1:{AWS_ACCOUNT_ID}:cluster/{AWS_EKS_CLUSTER_NAME}"
            ]
        }
    ],
    "Version": "2012-10-17"
}
```

建立 IAM User 後，將這個 Policy 附加上去。

---

## 步驟二：在 EKS 中建立 Access Entry

AWS EKS 目前有兩種方式可以將 IAM 身份對應至 K8S RBAC：

- **EKS Access Entry**（新方式，推薦）
- **aws-auth ConfigMap**（舊方式，仍支援）

### 方法一：使用 EKS Access Entry（推薦）

使用 Access Entry 前，叢集的驗證模式必須是 `API` 或 `API_AND_CONFIG_MAP`。若叢集還是舊的 `CONFIG_MAP` 模式，可以先切換：

```bash
aws eks update-cluster-config \
  --name {AWS_EKS_CLUSTER_NAME} \
  --access-config authenticationMode=API_AND_CONFIG_MAP
```

接著建立 Access Entry：

```bash
aws eks create-access-entry \
  --cluster-name {AWS_EKS_CLUSTER_NAME} \
  --principal-arn arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin \
  --username demo-admin \
  --kubernetes-groups demo-admin
```

### 方法二：修改 aws-auth ConfigMap（舊方式）

```bash
kubectl edit configmap aws-auth -n kube-system
```

在 `mapUsers` 欄位新增：

```yaml
mapUsers: |
  - userarn: arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin
    username: demo-admin
    groups:
      - demo-admin
```

---

## 步驟三：建立 Namespace Role 與 RoleBinding

在 `demo` namespace 中建立一個 `Role`，授予對常用資源的完整操作權限，再透過 `RoleBinding` 將其綁定至 `demo-admin` group：

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: demo-admin
  namespace: demo
rules:
  - apiGroups: ["*"]
    resources: ["pods", "pods/log", "pods/exec", "pods/portforward", "secrets", "ingresses", "ingresses/status", "services", "configmaps", "deployments", "replicasets", "statefulsets", "jobs", "cronjobs"]
    verbs: ["get", "list", "watch", "create", "patch", "update", "delete"]
  - apiGroups: ["*"]
    resources: ["serviceaccounts", "roles", "rolebindings"]
    verbs: ["get", "list", "watch", "create", "patch", "update", "delete"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: demo-admin
  namespace: demo
roleRef:
  kind: Role
  name: demo-admin
  apiGroup: rbac.authorization.k8s.io
subjects:
- kind: Group
  name: demo-admin
  apiGroup: rbac.authorization.k8s.io
```

```bash
kubectl apply -f role.yaml
```

---

## 步驟四：建立 ClusterRole 與 ClusterRoleBinding

只有 Namespace 層級的 Role 還不夠，許多 `kubectl` 操作（例如查看節點、列出 namespace）需要最小的 Cluster 層級權限。

建立一個 `ClusterRole`，僅授予 read-only 的 cluster 資源存取：

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: list-node-role
rules:
  - apiGroups: [""]
    resources: ["nodes", "persistentvolumes"]
    verbs: ["get", "watch", "list"]
  - apiGroups: [""]
    resources: ["namespaces"]
    verbs: ["get", "list"]
  - apiGroups: ["storage.k8s.io"]
    resources: ["storageclasses"]
    verbs: ["list", "watch"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: list-node-role-binding
subjects:
- kind: User
  name: demo-admin
  apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: list-node-role
  apiGroup: rbac.authorization.k8s.io
```

```bash
kubectl apply -f cluster-role.yaml
```

---

## 步驟五：設定使用者的 kubeconfig

讓目標使用者在其機器上執行以下指令取得 cluster 存取憑證：

```bash
aws eks update-kubeconfig \
  --region ap-northeast-1 \
  --name {AWS_EKS_CLUSTER_NAME}
```

---

## 驗證

確認目前使用者的 K8S 身份對應是否正確：

```bash
kubectl auth whoami
```

驗證是否能操作 `demo` namespace 的資源：

```bash
kubectl get pods -n demo
```

確認無法存取其他 namespace（應收到 `Forbidden`）：

```bash
kubectl get pods -n default
```

列出這個使用者在 `demo` namespace 擁有的所有權限：

```bash
kubectl auth can-i --list -n demo
```

---

## 另一種做法：使用 EKS Access Policy

如果只需要「這個 Namespace 的管理員」，不需要逐一挑選資源，可以把 AWS 內建的 Access Policy 以 Namespace 範圍關聯到 Access Entry，取代步驟三與步驟四。[EKS Access Policy 文件](https://docs.aws.amazon.com/eks/latest/userguide/access-policies.html)

```bash
aws eks associate-access-policy \
  --cluster-name {AWS_EKS_CLUSTER_NAME} \
  --principal-arn arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSAdminPolicy \
  --access-scope type=namespace,namespaces=demo
```

| 比較 | 自訂 Role／ClusterRole | EKS Access Policy |
|---|---|---|
| 權限細節 | 可精準挑選資源與動作 | 使用 AWS 預先定義的權限 |
| 管理位置 | Kubernetes RBAC YAML | EKS API（Console、CLI、Terraform） |
| 適合情境 | 需要客製權限、或已有 GitOps 管理 RBAC | 想快速授權、統一由 AWS 端管理 |

---

## 結論

- 讓 IAM 使用者管理特定 Namespace，需要 Access Entry（身分對應）、Role 與 RoleBinding（Namespace 權限），以及 ClusterRole（Cluster 層級唯讀權限）。
- 新叢集優先使用 Access Entry，`aws-auth` ConfigMap 只在舊叢集維持相容時使用。
- 不需要客製權限時，直接用 `AmazonEKSAdminPolicy` 搭配 Namespace 範圍最省事。
- 設定完成後，用 `kubectl auth whoami`、`kubectl auth can-i --list` 與存取其他 Namespace 的 `Forbidden` 結果驗證權限邊界。

## 常見問題

### 只建立 Role 和 RoleBinding，為什麼 kubectl 還是有些指令失敗？

Role 只能授權 Namespace 內的資源。像 `kubectl get nodes`、`kubectl get namespaces` 查詢的是 Cluster 層級資源，必須透過 ClusterRole 與 ClusterRoleBinding 授權。

### 執行 kubectl 時出現 `You must be logged in to the server (Unauthorized)`？

代表 EKS 不認得這個 IAM 身分。檢查 Access Entry 的 `principal-arn` 是否和 `aws sts get-caller-identity` 顯示的 ARN 完全一致，以及叢集驗證模式是否允許 Access Entry。

### 這個使用者可以替自己加更多權限嗎？

不行。Role 雖然允許建立 `roles` 與 `rolebindings`，但 Kubernetes RBAC 會阻止使用者授予超出自己現有權限的內容，所以他只能在 `demo` namespace 內分配自己已有的權限。[Kubernetes RBAC 防止權限提升](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#privilege-escalation-prevention-and-bootstrapping)

## 參考資料

- [Grant IAM users access to Kubernetes with EKS access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)
- [Associate access policies with access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-policies.html)
- [Kubernetes RBAC Authorization](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)
