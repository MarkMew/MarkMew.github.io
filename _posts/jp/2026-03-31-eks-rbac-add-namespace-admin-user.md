---
layout: post
title: "AWS EKS RBAC 入門：特定 Namespace に Admin ユーザーを追加する方法"
description: "AWS EKS で特定 Namespace に Admin ユーザーを追加する方法を解説します。IAM Policy、Access Entry、Role、RoleBinding、ClusterRole の設定に加え、EKS Access Policy を使う方法も比較します。"
author: Mark_Mew
date: 2026-03-31
last_modified_at: 2026-12-19
categories: [K8S]
tags: [EKS, K8S, RBAC, IAM]
keywords: [AWS EKS RBAC, EKS namespace admin, EKS Namespace 権限, Kubernetes RBAC, EKS Access Entry, EKS Access Policy, AmazonEKSAdminPolicy, IAM User, RoleBinding, ClusterRoleBinding]
lang: ja
---

**IAM ユーザーに EKS の特定 Namespace だけを管理させるには、3 つの作業が必要です。EKS Access Entry で IAM の ID を Kubernetes のユーザーまたはグループにマッピングし、その Namespace に Role と RoleBinding を作成してフル操作権限を付与し、さらに ClusterRole でノードや Namespace の一覧取得といった Cluster レベルの読み取り権限を補います。** Role だけでは足りないのは、多くの `kubectl` 操作が Cluster レベルのリソースを参照するためです。[Amazon EKS Access Entry ドキュメント](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)

権限を細かくカスタマイズする必要がなければ、AWS 組み込みの `AmazonEKSAdminPolicy` を Namespace スコープで Access Entry に関連付けるだけでもよく、RBAC の YAML を書く必要はありません。手順は記事末尾の[別の方法](#別の方法eks-access-policy-を使う)にまとめています。

この記事では `demo` namespace を例に、IAM から RBAC までの設定フローを一通り説明します。

---

## 流れの概要

1. IAM User を作成し、最小権限の Policy をアタッチする
2. EKS Access Entry を作成し、IAM User を K8S の ID にマッピングする
3. Namespace の Role と RoleBinding を作成する
4. ClusterRole と ClusterRoleBinding を作成する（最小限の Cluster 権限）
5. kubeconfig を設定して動作確認する

---

## ステップ 1：IAM Policy を作成する

`eks:DescribeCluster` の呼び出しを許可する IAM Policy を作成します。これは `aws eks update-kubeconfig` を実行するために必要な最低限の権限です：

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

IAM User を作成した後、この Policy をアタッチします。

---

## ステップ 2：EKS Access Entry を作成する

AWS EKS では IAM ID を K8S RBAC にマッピングする方法が 2 種類あります：

- **EKS Access Entry**（新しい方法・推薦）
- **aws-auth ConfigMap**（従来の方法・引き続き対応）

### 方法 1：EKS Access Entry を使う（推薦）

Access Entry を使うには、クラスターの認証モードが `API` または `API_AND_CONFIG_MAP` である必要があります。クラスターが従来の `CONFIG_MAP` モードのままなら、先に切り替えます：

```bash
aws eks update-cluster-config \
  --name {AWS_EKS_CLUSTER_NAME} \
  --access-config authenticationMode=API_AND_CONFIG_MAP
```

続いて Access Entry を作成します：

```bash
aws eks create-access-entry \
  --cluster-name {AWS_EKS_CLUSTER_NAME} \
  --principal-arn arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin \
  --username demo-admin \
  --kubernetes-groups demo-admin
```

### 方法 2：aws-auth ConfigMap を編集する（従来の方法）

```bash
kubectl edit configmap aws-auth -n kube-system
```

`mapUsers` フィールドに以下を追加します：

```yaml
mapUsers: |
  - userarn: arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin
    username: demo-admin
    groups:
      - demo-admin
```

---

## ステップ 3：Namespace の Role と RoleBinding を作成する

`demo` namespace に `Role` を作成し、よく使うリソースへのフルアクセス権限を付与します。次に `RoleBinding` で `demo-admin` グループにバインドします：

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

## ステップ 4：ClusterRole と ClusterRoleBinding を作成する

Namespace スコープの Role だけでは不十分です。多くの `kubectl` 操作（例：ノードの確認、namespace の一覧取得）には最小限の Cluster レベル権限が必要です。

cluster リソースへの read-only アクセスのみを付与する `ClusterRole` を作成します：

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

## ステップ 5：ユーザーの kubeconfig を設定する

対象ユーザーのマシンで以下のコマンドを実行し、クラスターのアクセス認証情報を取得します：

```bash
aws eks update-kubeconfig \
  --region ap-northeast-1 \
  --name {AWS_EKS_CLUSTER_NAME}
```

---

## 動作確認

現在のユーザーの K8S ID マッピングを確認します：

```bash
kubectl auth whoami
```

`demo` namespace のリソースへのアクセスを確認します：

```bash
kubectl get pods -n demo
```

他の namespace へのアクセスが拒否されることを確認します（`Forbidden` が返ってくるはずです）：

```bash
kubectl get pods -n default
```

このユーザーが `demo` namespace で持つ権限をすべて一覧表示します：

```bash
kubectl auth can-i --list -n demo
```

---

## 別の方法：EKS Access Policy を使う

「この Namespace の管理者」であればよく、リソースを個別に選ぶ必要がない場合は、AWS 組み込みの Access Policy を Namespace スコープで Access Entry に関連付けることで、ステップ 3 とステップ 4 を置き換えられます。[EKS Access Policy ドキュメント](https://docs.aws.amazon.com/eks/latest/userguide/access-policies.html)

```bash
aws eks associate-access-policy \
  --cluster-name {AWS_EKS_CLUSTER_NAME} \
  --principal-arn arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSAdminPolicy \
  --access-scope type=namespace,namespaces=demo
```

| 比較 | カスタム Role／ClusterRole | EKS Access Policy |
|---|---|---|
| 権限の細かさ | リソースと操作を細かく選べる | AWS 定義済みの権限を使う |
| 管理場所 | Kubernetes RBAC の YAML | EKS API（Console、CLI、Terraform） |
| 向いているケース | 権限をカスタマイズしたい、または GitOps で RBAC を管理している | すばやく権限を付与したい、AWS 側で一元管理したい |

---

## まとめ

- IAM ユーザーに特定 Namespace を管理させるには、Access Entry（ID のマッピング）、Role と RoleBinding（Namespace の権限）、ClusterRole（Cluster レベルの読み取り権限）が必要です。
- 新しいクラスターでは Access Entry を優先し、`aws-auth` ConfigMap は古いクラスターとの互換性維持にのみ使います。
- 権限をカスタマイズする必要がなければ、`AmazonEKSAdminPolicy` を Namespace スコープで使うのが最も手軽です。
- 設定後は `kubectl auth whoami`、`kubectl auth can-i --list`、他の Namespace へのアクセスで `Forbidden` になることを確認し、権限の境界を検証しましょう。

## よくある質問

### Role と RoleBinding だけ作成したのに、一部の kubectl コマンドが失敗するのはなぜですか？

Role で許可できるのは Namespace 内のリソースだけです。`kubectl get nodes` や `kubectl get namespaces` は Cluster レベルのリソースを参照するため、ClusterRole と ClusterRoleBinding による許可が必要です。

### kubectl の実行時に `You must be logged in to the server (Unauthorized)` が出ます

EKS がこの IAM の ID を認識していません。Access Entry の `principal-arn` が `aws sts get-caller-identity` で表示される ARN と完全に一致しているか、クラスターの認証モードが Access Entry を許可しているかを確認してください。

### このユーザーは自分自身にさらに権限を追加できますか？

できません。Role で `roles` と `rolebindings` の作成を許可していても、Kubernetes RBAC は自分が持っている以上の権限を付与することを防ぎます。そのため、このユーザーが `demo` namespace 内で割り当てられるのは自分がすでに持っている権限だけです。[Kubernetes RBAC の権限昇格防止](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#privilege-escalation-prevention-and-bootstrapping)

## 参考資料

- [Grant IAM users access to Kubernetes with EKS access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)
- [Associate access policies with access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-policies.html)
- [Kubernetes RBAC Authorization](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)
