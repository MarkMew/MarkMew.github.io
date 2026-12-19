---
layout: post
title: "AWS EKS IRSA 教學：讓 Pod 透過 Service Account 取得 IAM Role 權限"
description: "本文示範如何在 AWS EKS 中使用 IRSA（IAM Roles for Service Accounts），讓 Pod 透過 Kubernetes Service Account 安全取得 IAM Role 權限，並存取 S3 與 Secrets Manager，附上 OIDC Provider 確認與驗證步驟。"
author: Mark_Mew
categories: [K8S]
tags: [EKS, K8S, IAM]
keywords: [AWS EKS IRSA, EKS IRSA 教學, EKS Service Account IAM Role, EKS Pod AWS 權限, EKS Pod 存取 S3, EKS Secrets Manager, IAM Roles for Service Accounts, Kubernetes Service Account IAM Role]
lang: zh-TW
date: 2026-4-10
last_modified_at: 2026-12-19
---

**要讓 EKS 裡的 Pod 安全取得 AWS 權限，不需要 IAM User Access Key，用 IRSA（IAM Roles for Service Accounts）把 Kubernetes Service Account 對應到 IAM Role 即可。** 做法分三步：確認叢集已建立 IAM OIDC Provider、建立一個信任該 Service Account 的 IAM Role、在 Service Account 加上 `eks.amazonaws.com/role-arn` annotation。Pod 啟動後，AWS SDK 會自動用 Service Account 的 token 向 STS 換取暫時憑證。[AWS IRSA 文件](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html)

本文以一個資料庫備份 CronJob 為例：Pod 要從 Secrets Manager 取得資料庫帳密，再把備份檔上傳到 S3。若你的叢集較新、想減少 OIDC 設定，也可以參考 [IRSA 轉 Pod Identity 的比較與遷移](/posts/eks-irsa-to-pod-identity-migration/)。

## 為什麼不用 IAM User Access Key

替資料庫安排定期備份的 CronJob 是很合理的需求。資料庫憑證可以透過 Secrets Manager 加上輪替機制管理，但如果上傳 S3 還要另外建立一組固定的 IAM User Access Key，就會多出一組要保管、輪替、外洩時要追查的長期憑證。

IRSA 讓 Pod 在執行時才取得暫時性權限，憑證會自動過期與更新，應用程式裡不需要保存任何金鑰；權限也綁定在特定 Namespace 的特定 Service Account 上，其他 Pod 拿不到。

## 範例情境：備份 CronJob

以下設定包含 Namespace、透過 Secrets Store CSI Driver 掛載 Secrets Manager 的 SecretProviderClass、帶有 IRSA annotation 的 ServiceAccount，以及 CronJob：

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: database-backup

---
apiVersion: secrets-store.csi.x-k8s.io/v1
kind: SecretProviderClass
metadata:
  namespace: database-backup
  name: example
spec:
  provider: aws
  secretObjects:
    - secretName: example-db-secret
      type: Opaque
      data:
        - key: db-user
          objectName: db-user
        - key: db-password
          objectName: db-password
        - key: db-host
          objectName: db-host
        - key: db-port
          objectName: db-port
  parameters:
    objects:  |
      - objectName: "<database_arn>"
        objectType: secretsmanager
        jmesPath:
          - path: username
            objectAlias: db-user
          - path: password
            objectAlias: db-password
          - path: host
            objectAlias: db-host
          - path: "port | to_string(@)"
            objectAlias: db-port
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: database-backup-sa
  namespace: database-backup
  annotations:
    eks.amazonaws.com/role-arn: <iam_role_arn>
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: bpm-backup
  namespace: database-backup
spec:
  schedule: "13 */2 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          serviceAccountName: database-backup-sa
          containers:
            - name: example-backup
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
                DATABASE="example-backup"
                apk add --no-cache aws-cli
                BACKUP_FILE="/tmp/example_backup_$(date +%Y%m%d_%H%M%S).sql"
                PGPASSWORD=$PASSWORD pg_dump -h $HOST -p $PORT -U $USERNAME -d $DATABASE -f $BACKUP_FILE
                aws s3 cp $BACKUP_FILE s3://<bucket_name>/example-backup/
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
                secretProviderClass: example
          restartPolicy: OnFailure
```

AWS 的 Secrets Store CSI Provider 也是用 Pod 的 Service Account 身分去讀 Secrets Manager，所以讀取機密和上傳 S3 用的是同一個 IAM Role。

> SecretProviderClass 裡的 `secretObjects` 需要 CSI Driver 啟用 `syncSecret.enabled` 才會建立 Kubernetes Secret，否則會遇到 Secret 不存在的錯誤，詳見 [EKS Secrets Store CSI 同步問題](/posts/eks-secrets-store-csi-sync-secret/)。
{: .prompt-info}

## 步驟一：確認叢集有 IAM OIDC Provider

IRSA 依賴叢集的 IAM OIDC Identity Provider，讓 AWS IAM 信任 EKS 簽發的 Service Account token。用 `eksctl` 或常見的 Terraform 模組建立叢集時通常會一併建立，但從 Console 建立的叢集不一定有，先確認：

```bash
# 取得叢集的 OIDC issuer
aws eks describe-cluster --name <cluster_name> \
  --query "cluster.identity.oidc.issuer" --output text

# 確認 IAM 中是否已有對應的 Provider（比對 issuer 最後一段 ID）
aws iam list-open-id-connect-providers
```

若沒有，可以用 `eksctl` 建立：

```bash
eksctl utils associate-iam-oidc-provider --cluster <cluster_name> --approve
```

## 步驟二：建立 IAM Role 與權限政策

建立 IAM Role 並記下 ARN，填入上面 ServiceAccount 的 annotation：

`eks.amazonaws.com/role-arn: <iam_role_arn>`

接著替這個 Role 綁定可以存取 Secrets Manager 與上傳 S3 的 Policy。如果 Secrets Manager 的內容使用自訂 KMS Key 加密，記得一併加上 KMS 權限：

```json
{
    "Statement": [
        {
            "Action": [
                "kms:Decrypt",
                "kms:Encrypt"
            ],
            "Effect": "Allow",
            "Resource": [
                "<kms_key_arn>"
            ]
        },
        {
            "Action": [
                "secretsmanager:GetResourcePolicy",
                "secretsmanager:GetSecretValue",
                "secretsmanager:DescribeSecret",
                "secretsmanager:ListSecretVersionIds"
            ],
            "Effect": "Allow",
            "Resource": [
                "<secrets_manager_arn>"
            ]
        },
        {
            "Action": [
                "secretsmanager:ListSecrets"
            ],
            "Effect": "Allow",
            "Resource": "*"
        },
        {
            "Action": [
                "s3:PutObject",
                "s3:PutObjectAcl"
            ],
            "Effect": "Allow",
            "Resource": "arn:aws:s3:::<bucket_name>/*"
        }
    ],
    "Version": "2012-10-17"
}
```

> 這份 Policy 偏寬鬆。只讀取機密時，`secretsmanager:GetSecretValue`、`secretsmanager:DescribeSecret` 與 `kms:Decrypt` 通常就夠；Bucket 若已停用 ACL（S3 預設值），也不需要 `s3:PutObjectAcl`。正式環境建議再縮小。
{: .prompt-tip}

## 步驟三：設定 Trust Relationship

真正讓 IRSA 生效的關鍵是 IAM Role 的信任關係（trust relationship）。它告訴 IAM：只有來自這個叢集 OIDC Provider、且身分是指定 Service Account 的 token，才能 assume 這個 Role。

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Principal": {
                "Federated": "arn:aws:iam::<aws_account_id>:oidc-provider/oidc.eks.ap-northeast-1.amazonaws.com/id/<identity_provider_id>"
            },
            "Action": "sts:AssumeRoleWithWebIdentity",
            "Condition": {
                "StringEquals": {
                    "oidc.eks.ap-northeast-1.amazonaws.com/id/<identity_provider_id>:sub": "system:serviceaccount:database-backup:database-backup-sa",
                    "oidc.eks.ap-northeast-1.amazonaws.com/id/<identity_provider_id>:aud": "sts.amazonaws.com"
                }
            }
        }
    ]
}
```

這份信任關係的重點在於兩個條件：

1. `sub` 必須精準對應到 `system:serviceaccount:<namespace>:<service_account>`
2. `aud` 必須是 `sts.amazonaws.com`

只要這兩個條件成立，Pod 就能以該 Service Account 的身分，透過 OIDC 向 AWS STS 取得暫時性憑證。

## 步驟四：驗證 Pod 拿到的身分

annotation 只會套用到**之後建立**的 Pod。若是在既有 Deployment 上補 annotation，要重新建立 Pod 才會生效；CronJob 則在下一次排程時套用。

確認 Pod 裡已注入 IRSA 的環境變數：

```bash
kubectl exec -n database-backup <pod_name> -- env | grep AWS_
```

應該會看到 `AWS_ROLE_ARN` 與 `AWS_WEB_IDENTITY_TOKEN_FILE`。接著確認實際使用的身分：

```bash
kubectl exec -n database-backup <pod_name> -- aws sts get-caller-identity
```

回傳的 `Arn` 若是 `assumed-role/<role_name>/...`，代表 IRSA 已經生效。

## 結論

- EKS 上的 Pod 需要 AWS 權限時，用 IRSA 取代 IAM User Access Key，憑證自動輪替、不必保存在應用程式裡。
- 設定順序：確認 OIDC Provider → 建立 IAM Role 與權限 → 設定 trust relationship → ServiceAccount 加 annotation。
- trust relationship 的 `sub` 決定哪個 Namespace 的哪個 Service Account 能使用這個 Role，要寫精確。
- 用 `env | grep AWS_` 與 `aws sts get-caller-identity` 驗證；補 annotation 後記得重建 Pod。

## 常見問題

### Pod 出現 `Not authorized to perform sts:AssumeRoleWithWebIdentity`？

通常是 trust relationship 的條件不符。檢查 `sub` 裡的 Namespace 與 Service Account 名稱是否和 Pod 實際使用的一致，以及 OIDC Provider 的 ID 是否屬於這個叢集。

### Pod 裡沒有 `AWS_ROLE_ARN` 環境變數？

代表 EKS 沒有替這個 Pod 注入 IRSA 設定。確認 Pod 的 `serviceAccountName` 指向有 annotation 的 Service Account，並在加上 annotation 後重新建立 Pod。

### IRSA 和 EKS Pod Identity 該選哪一個？

兩者都能讓 Pod 取得 IAM Role 權限。IRSA 相容性最廣；Pod Identity 不需要每個叢集各自設定 OIDC Provider 與 trust policy，管理較集中。比較與遷移步驟請見 [EKS IRSA 如何轉換成 Pod Identity](/posts/eks-irsa-to-pod-identity-migration/)。

## 參考資料

- [IAM roles for service accounts](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html)
- [Create an IAM OIDC provider for your cluster](https://docs.aws.amazon.com/eks/latest/userguide/enable-iam-roles-for-service-accounts.html)
- [Assign IAM roles to Kubernetes service accounts](https://docs.aws.amazon.com/eks/latest/userguide/associate-service-account-role.html)
