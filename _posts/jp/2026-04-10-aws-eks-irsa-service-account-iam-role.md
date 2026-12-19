---
layout: post
title: "AWS EKS IRSA 解説: Pod が Service Account 経由で IAM Role を使う方法"
description: "AWS EKS で IRSA（IAM Roles for Service Accounts）を設定し、Pod が Kubernetes Service Account 経由で IAM Role を利用して S3 や Secrets Manager に安全にアクセスする方法を、OIDC プロバイダーの確認と動作確認の手順付きで解説します。"
author: Mark_Mew
categories: [K8S]
tags: [EKS, K8S, IAM]
keywords: [AWS EKS IRSA, EKS IRSA 入門, EKS IRSA 設定, EKS Service Account IAM Role, EKS Pod AWS 権限, EKS Pod S3 アクセス, EKS Secrets Manager, IAM Roles for Service Accounts, Kubernetes Service Account IAM Role]
lang: ja
date: 2026-4-10
last_modified_at: 2026-12-19
---

**EKS の Pod に AWS の権限を安全に持たせるには、IAM User の Access Key は不要です。IRSA（IAM Roles for Service Accounts）で Kubernetes の Service Account を IAM Role に対応付ければ十分です。** 手順は 3 つで、クラスターに IAM OIDC プロバイダーがあることを確認し、その Service Account を信頼する IAM Role を作成し、Service Account に `eks.amazonaws.com/role-arn` annotation を付けます。Pod が起動すると、AWS SDK は Service Account のトークンを使って STS から一時的な認証情報を自動的に取得します。[AWS IRSA ドキュメント](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html)

この記事では、データベースのバックアップ CronJob を例にします。Pod は Secrets Manager からデータベースの認証情報を取得し、バックアップファイルを S3 にアップロードします。比較的新しいクラスターで OIDC の設定を減らしたい場合は、[IRSA から Pod Identity への移行と比較](/ja/posts/eks-irsa-to-pod-identity-migration/)も参考にしてください。

## IAM User の Access Key を使わない理由

データベースの定期バックアップ用 CronJob を用意するのはごく自然な要件です。データベースの認証情報は Secrets Manager とローテーションで管理できますが、S3 へのアップロードのために固定の IAM User Access Key を別途作成すると、保管・ローテーション・漏えい時の調査が必要な長期認証情報が 1 つ増えてしまいます。

IRSA なら Pod は実行時にだけ一時的な権限を取得し、認証情報は自動的に失効・更新されるため、アプリケーション内に鍵を保存する必要がありません。権限は特定の Namespace の特定の Service Account に紐づくので、他の Pod からは使えません。

## 例：バックアップ CronJob

次の設定には、Namespace、Secrets Store CSI Driver で Secrets Manager をマウントする SecretProviderClass、IRSA の annotation を付けた ServiceAccount、そして CronJob が含まれています。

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

AWS の Secrets Store CSI Provider も Pod の Service Account の ID で Secrets Manager を読み取るため、シークレットの読み取りと S3 へのアップロードには同じ IAM Role が使われます。

> SecretProviderClass の `secretObjects` で Kubernetes Secret を作成するには、CSI Driver で `syncSecret.enabled` を有効にする必要があります。有効でないと Secret が存在しないエラーになります。詳しくは [EKS Secrets Store CSI の同期問題](/ja/posts/eks-secrets-store-csi-sync-secret/)を参照してください。
{: .prompt-info}

## ステップ 1：クラスターに IAM OIDC プロバイダーがあるか確認する

IRSA は、クラスターの IAM OIDC Identity Provider に依存しています。これによって AWS IAM が EKS の発行する Service Account トークンを信頼できるようになります。`eksctl` や一般的な Terraform モジュールでクラスターを作成した場合は通常一緒に作成されますが、Console から作成したクラスターには存在しないこともあるため、まず確認します。

```bash
# クラスターの OIDC issuer を取得する
aws eks describe-cluster --name <cluster_name> \
  --query "cluster.identity.oidc.issuer" --output text

# IAM に対応するプロバイダーがあるか確認する（issuer 末尾の ID と照合）
aws iam list-open-id-connect-providers
```

なければ `eksctl` で作成できます。

```bash
eksctl utils associate-iam-oidc-provider --cluster <cluster_name> --approve
```

## ステップ 2：IAM Role と権限ポリシーを作成する

IAM Role を作成して ARN を控え、上の ServiceAccount の annotation に設定します。

`eks.amazonaws.com/role-arn: <iam_role_arn>`

次に、この Role に Secrets Manager へのアクセスと S3 へのアップロードを許可する Policy をアタッチします。Secrets Manager の内容をカスタマー管理の KMS Key で暗号化している場合は、KMS の権限も忘れずに追加してください。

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

> この Policy はやや広めです。シークレットを読むだけなら、通常は `secretsmanager:GetSecretValue`、`secretsmanager:DescribeSecret`、`kms:Decrypt` で足ります。バケットの ACL が無効（S3 のデフォルト）なら `s3:PutObjectAcl` も不要です。本番環境ではさらに絞り込むことをおすすめします。
{: .prompt-tip}

## ステップ 3：Trust Relationship を設定する

IRSA を実際に機能させる鍵は、IAM Role の信頼関係（trust relationship）です。このクラスターの OIDC プロバイダーから発行され、かつ指定した Service Account の ID を持つトークンだけがこの Role を引き受けられることを IAM に伝えます。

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

この信頼関係のポイントは 2 つの条件です。

1. `sub` が `system:serviceaccount:<namespace>:<service_account>` と正確に一致すること
2. `aud` が `sts.amazonaws.com` であること

この 2 つが満たされれば、Pod はその Service Account の ID で OIDC を通じて AWS STS から一時的な認証情報を取得できます。

## ステップ 4：Pod が取得した ID を確認する

annotation が適用されるのは、**その後に作成される** Pod だけです。既存の Deployment に annotation を追加した場合は Pod を作り直す必要があります。CronJob は次回のスケジュール実行から適用されます。

Pod に IRSA の環境変数が注入されているか確認します。

```bash
kubectl exec -n database-backup <pod_name> -- env | grep AWS_
```

`AWS_ROLE_ARN` と `AWS_WEB_IDENTITY_TOKEN_FILE` が表示されるはずです。続いて、実際に使われている ID を確認します。

```bash
kubectl exec -n database-backup <pod_name> -- aws sts get-caller-identity
```

返ってきた `Arn` が `assumed-role/<role_name>/...` であれば、IRSA は有効になっています。

## まとめ

- EKS の Pod に AWS 権限が必要なときは、IAM User の Access Key の代わりに IRSA を使いましょう。認証情報は自動でローテーションされ、アプリケーションに保存する必要もありません。
- 設定の順序は、OIDC プロバイダーの確認 → IAM Role と権限の作成 → trust relationship の設定 → ServiceAccount への annotation 追加です。
- trust relationship の `sub` は、どの Namespace のどの Service Account がこの Role を使えるかを決めるため、正確に書く必要があります。
- `env | grep AWS_` と `aws sts get-caller-identity` で確認し、annotation を追加した後は Pod の再作成を忘れないようにしましょう。

## よくある質問

### Pod で `Not authorized to perform sts:AssumeRoleWithWebIdentity` が出ます

多くの場合、trust relationship の条件が一致していません。`sub` の Namespace と Service Account 名が Pod で実際に使われているものと同じか、OIDC プロバイダーの ID がこのクラスターのものかを確認してください。

### Pod に `AWS_ROLE_ARN` 環境変数がありません

EKS がこの Pod に IRSA の設定を注入していません。Pod の `serviceAccountName` が annotation 付きの Service Account を指しているかを確認し、annotation を追加した後に Pod を作り直してください。

### IRSA と EKS Pod Identity はどちらを選ぶべきですか？

どちらも Pod に IAM Role の権限を与えられます。IRSA は最も互換性が広く、Pod Identity はクラスターごとに OIDC プロバイダーや trust policy を設定する必要がないため、管理を集約しやすいのが特徴です。比較と移行手順は [EKS IRSA を Pod Identity に移行する方法](/ja/posts/eks-irsa-to-pod-identity-migration/)を参照してください。

## 参考資料

- [IAM roles for service accounts](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html)
- [Create an IAM OIDC provider for your cluster](https://docs.aws.amazon.com/eks/latest/userguide/enable-iam-roles-for-service-accounts.html)
- [Assign IAM roles to Kubernetes service accounts](https://docs.aws.amazon.com/eks/latest/userguide/associate-service-account-role.html)
