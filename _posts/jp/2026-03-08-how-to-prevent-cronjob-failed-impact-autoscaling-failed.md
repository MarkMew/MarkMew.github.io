---
layout: post
title: "EKS の CronJob 失敗でノードのスケールが止まる？Pod の滞留を防ぐ 3 つの設定"
description: "EKS のバックアップ CronJob が失敗し、ノードのスケールアウトも遅れた事例。Job の失敗、Pending Pod のイベント、オートスケーラーのログを切り分け、concurrencyPolicy、backoffLimit、activeDeadlineSeconds、ResourceQuota で失敗した Pod がクラスターを圧迫しないようにする方法を解説します。"
author: Mark_Mew
category: K8S
tags: [EKS, K8S]
keywords: [EKS CronJob 失敗, CronJob Pod 滞留, concurrencyPolicy Forbid, backoffLimit, activeDeadlineSeconds, ワーカーノード スケールアウト 失敗, Cluster Autoscaler Pending Pod]
lang: ja
date: 2026-3-8
last_modified_at: 2026-12-19
---

**CronJob の失敗がワーカーノードのスケールに影響するのは、失敗した Job や止まった Job に上限がないことが主な原因です。古い Job が終わらないうちにスケジュールどおり新しい Job が作られ、Pod が溜まり続けてリソースを占有します。** 対策は CronJob に 3 つの設定を加えることです。`concurrencyPolicy: Forbid` で重複実行を禁止し、`backoffLimit` でリトライ回数を、`activeDeadlineSeconds` で 1 回の実行時間を制限します。さらに Namespace の ResourceQuota で合計使用量を制限すれば、設定ミスのある CronJob 1 つでクラスター全体を使い切ることはなくなります。[Kubernetes CronJob ドキュメント](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)

この記事は、EKS の運用中に遭遇したケースの記録です。データベースのバックアップ CronJob が大量に失敗し、同時に新しい Deployment がノードにスケジュールされず、自動スケールも追いつかない状態になりました。

## 問題の CronJob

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

この設定は 10 分ごとに実行されますが、制限が何もありません。

- `concurrencyPolicy` のデフォルトは `Allow` です。前の Job が実行中やリトライ中でも、次の Job がそのまま作成されます。
- `activeDeadlineSeconds` がないため、止まった Job（たとえば `pg_dump` がデータベースに接続できず待ち続ける場合）は自分では終了しません。
- `backoffLimit` のデフォルトは 6 で、`restartPolicy: OnFailure` と組み合わさると、エラーのあるプログラムはしばらく再起動を繰り返してから諦めます。

その結果、終わらない Pod が 1 時間に最大 6 個ずつ増えていきます。これらの requests によってスケジューラーはリソース不足と判断し、Cluster Autoscaler や Karpenter がノードを追加し続けます。ノード数の上限に達すると、他の正常な Deployment は Pending のままになります。

オートスケールの上限を引き上げれば一時的にはしのげますが、設定ミスのある CronJob 1 つで運用コストを増やすことになり、根本的な解決にはなりません。

## まず CronJob が原因かを確認する

1. Job の状態を確認し、失敗した Job や長時間実行中の Job が大量にないかを見ます。

   ```bash
   kubectl get jobs -n operating --sort-by=.metadata.creationTimestamp
   ```

2. Pending の Pod を探し、スケジュールできない理由を確認します。

   ```bash
   kubectl get pods -A --field-selector=status.phase=Pending
   kubectl describe pod <pending-pod> -n <namespace>
   ```

   Events に `Insufficient cpu` や `Insufficient memory` が出ていれば、ノードのリソースが埋まっています。

3. イベントを時系列に並べ、CronJob が Pod を作成する頻度と照らし合わせます。

   ```bash
   kubectl get events -n operating --sort-by=.lastTimestamp
   ```

4. オートスケーラーが上限に達していないかを確認します。Cluster Autoscaler の例です。

   ```bash
   kubectl -n kube-system logs deploy/cluster-autoscaler | grep -iE "max|scale"
   ```

## 対策：CronJob に制限を加える

**1. 重複実行を禁止する**

前回の実行が終わっていなければ今回のスケジュールをスキップし、失敗した Pod が積み重なるのを防ぎます。

```yaml
spec:
  concurrencyPolicy: Forbid
```

**2. リトライ回数と実行時間を制限する**

プログラム自体にバグがある場合、修正されるまでリトライは失敗し続けるだけなので、上限を設けます。

```yaml
spec:
  jobTemplate:
    spec:
      backoffLimit: 2 # 2 回失敗したら諦める
      activeDeadlineSeconds: 600 # 成功・失敗にかかわらず 10 分を超えたら終了
```

**3. 履歴は少しだけ残す（任意）**

ログは最終的にログサーバーへ転送されるため、クラスター内には直近の数件だけ残せば十分です。

```yaml
spec:
  failedJobsHistoryLimit: 1
  successfulJobsHistoryLimit: 3
```

すべて加えると次のようになります。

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
      activeDeadlineSeconds: 600 # 成功・失敗にかかわらず 10 分を超えたら終了
      backoffLimit: 2 # 2 回失敗したら諦める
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

> コンテナの実行時に `apk add --no-cache aws-cli` するのはよい方法ではありません。実行のたびにダウンロードが発生し、パッケージ取得の失敗でバックアップ自体が失敗することもあります。少なくとも initContainer に移し、できればツールを入れ済みのイメージを自分でビルドしましょう。
{: .prompt-warning}

## もう一段の保護：Namespace の ResourceQuota

CronJob の設定で制御できるのはその CronJob 自身だけです。スケジュールジョブを置く Namespace に ResourceQuota を設定しておけば、今後誰かが別の誤った CronJob を作っても使えるリソースに上限があり、クラスター全体のスケールアウトを引き起こすことはありません。[Kubernetes ResourceQuota ドキュメント](https://kubernetes.io/docs/concepts/policy/resource-quotas/)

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

値は実際のワークロードに合わせて調整してください。クォータを超えると新しい Pod は Pending でスケールを待つのではなく作成自体が失敗するため、問題にも気づきやすくなります。

## リリース前のチェック

根本的な解決はバグのあるプログラムを直すことです。リリース前に、次の方法で明らかな設定ミスを防げます。

* 構文とスキーマの検証：

  ```bash
  kubeconform -summary -strict my-cronjob.yaml
  ```

* kube-score や KubeLinter で静的解析を行い、リソース制限の欠落など一般的な問題をチェックする。
* サーバー側の Dry Run で、API Server がこの設定を受け付けるか確認する：

  ```bash
  kubectl apply -f my-cronjob.yaml --dry-run=server
  ```

## まとめ

- CronJob がノードのスケールを妨げる原因は、失敗した Job や止まった Job に上限がなく、Pod が溜まり続けることです。
- すべての CronJob に `concurrencyPolicy: Forbid`（または `Replace`）、`backoffLimit`、`activeDeadlineSeconds` を設定しましょう。
- Namespace の ResourceQuota でスケジュールジョブの合計使用量を制限し、1 つのミスがクラスター全体に波及しないようにします。
- オートスケールの上限を上げるとミスのコストが増えるだけです。まず Job の状態、Pending イベント、オートスケーラーのログで原因を確認しましょう。

## 参考資料

1. [Kubernetes CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)
2. [Kubernetes Jobs：Pod backoff failure policy と activeDeadlineSeconds](https://kubernetes.io/docs/concepts/workloads/controllers/job/)
3. [Kubernetes Resource Quotas](https://kubernetes.io/docs/concepts/policy/resource-quotas/)
