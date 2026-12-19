---
layout: post
title: "EC2 User Data 教學：開機時自動建立 Linux 使用者與 SSH Key"
description: "用 EC2 User Data 在 Amazon Linux 2023 與 Ubuntu 開機時自動建立使用者、寫入 SSH 公鑰與 sudo 權限，並說明執行時機、失敗排查與不該放進 User Data 的資料。"
author: Mark_Mew
category: AWS
tags: [AWS, EC2]
keywords: [EC2 User Data, User Data 建立使用者, EC2 新增 SSH 使用者, cloud-init, Amazon Linux 2023 User Data, Ubuntu User Data, Auto Scaling Group User Data]
lang: zh-TW
date: 2026-3-3
last_modified_at: 2026-12-19
---

**要讓每台新開的 EC2 自動建立相同的 Linux 使用者與 SSH Key，把建立帳號的 Shell Script 放進 User Data 即可。** EC2 第一次開機時，cloud-init 會以 root 身分執行這段 Script，所以不論是手動建立、Launch Template，或由 Auto Scaling Group 擴展出來的機器，都會帶著同樣的初始設定。[AWS User Data 說明](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/user-data.html)

User Data 預設**只在第一次開機時執行**，重新開機不會再跑一次；Script 失敗時 EC2 仍會正常啟動，只是設定不完整，要到 `/var/log/cloud-init-output.log` 查看原因。另外，User Data 不是機密資料，可以讀取執行個體屬性的人都看得到內容，**只能放公鑰，不要放密碼、Access Key 或私鑰**。

## 什麼情況適合用 User Data

只有一台機器時，登入後手動執行一次 Script 就好。但遇到下面這些情況，就該在建立機器時自動完成：

- 多台 EC2 需要相同的使用者帳號
- 機器由 Auto Scaling Group 依負載自動建立，無法事先登入設定
- 機器會定期汰換重建，手動設定容易漏掉

如果需求是「讓很多人登入維運」，也可以考慮不發 SSH Key，改用 [Systems Manager Session Manager](/posts/use-systems-manager-to-manage-server-on-aws/) 透過 IAM 控管登入權限。

## Amazon Linux 2023 範例

```bash
#!/bin/bash
set -euo pipefail

user="mark"
pubkey="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA... mark"

adduser "$user"
usermod -aG wheel "$user"

# 寫入公鑰，允許 SSH 登入
mkdir -p "/home/$user/.ssh"
echo "$pubkey" >> "/home/$user/.ssh/authorized_keys"

# 設定擁有者與權限
chown -R "$user:$user" "/home/$user/.ssh"
chmod 700 "/home/$user/.ssh"
chmod 600 "/home/$user/.ssh/authorized_keys"
```

Amazon Linux 的管理群組是 `wheel`。若這個使用者不需要 sudo，拿掉 `usermod` 那一行即可。

## Ubuntu 範例

```bash
#!/bin/bash
set -euo pipefail

user="mark"
pubkey="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA... mark"

adduser --disabled-password --gecos "" "$user"
usermod -aG adm,sudo "$user"
echo "$user ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/90-$user"
chmod 440 "/etc/sudoers.d/90-$user"

mkdir -p "/home/$user/.ssh"
echo "$pubkey" >> "/home/$user/.ssh/authorized_keys"

chown -R "$user:$user" "/home/$user/.ssh"
chmod 700 "/home/$user/.ssh"
chmod 600 "/home/$user/.ssh/authorized_keys"
```

`--disabled-password` 讓這個帳號只能用 SSH Key 登入。sudo 規則寫在獨立的 `/etc/sudoers.d/` 檔案，之後要撤銷權限時直接刪除該檔即可。

> 公鑰字串要寫在同一行。如果複製時被換行切開，`authorized_keys` 會變成兩行無效的內容，SSH 會一直顯示 `Permission denied (publickey)`。
{: .prompt-warning}

## 另一種寫法：cloud-config

User Data 除了 Shell Script，也可以用 cloud-init 的 `#cloud-config` 格式宣告使用者，不用自己處理目錄和權限。[AWS re:Post 說明](https://repost.aws/knowledge-center/ec2-user-account-cloud-init-user-data)

```yaml
#cloud-config
users:
  - default
  - name: mark
    groups: sudo
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA... mark
```

`- default` 要保留，否則系統預設的 `ec2-user` 或 `ubuntu` 帳號不會建立。在 Amazon Linux 上，`groups` 要改成 `wheel`。

## Script 沒有生效時怎麼排查

1. **確認 Script 有沒有執行**：登入機器查看 cloud-init 的輸出紀錄。

   ```bash
   sudo cat /var/log/cloud-init-output.log
   ```

2. **確認 User Data 內容是否正確**：在 EC2 Console 點選執行個體，進入 **Actions > Instance settings > Edit user data** 查看，或在機器內透過 IMDSv2 讀取。

   ```bash
   TOKEN=$(curl -sX PUT http://169.254.169.254/latest/api/token \
     -H 'X-aws-ec2-metadata-token-ttl-seconds: 300')
   curl -s -H "X-aws-ec2-metadata-token: $TOKEN" \
     http://169.254.169.254/latest/user-data
   ```

3. **確認是不是第一次開機**：修改既有機器的 User Data 後重新開機，Script 預設不會再執行。要套用新設定，請用新的 Launch Template 版本重建機器。

> Bash 預設遇到錯誤會繼續執行下一行。範例開頭加上 `set -euo pipefail`，讓 Script 在第一個錯誤就停止，比較容易從 log 找到出錯的位置。
{: .prompt-info}

## 結論

- 多台 EC2 或 Auto Scaling Group 需要相同的使用者時，把建立帳號的 Script 放進 User Data，開機時自動完成。
- User Data 只在第一次開機執行，失敗時機器仍會啟動，排查從 `/var/log/cloud-init-output.log` 開始。
- User Data 內容對有權限的人是可見的，只放公鑰，不放任何密碼或金鑰。
- 只是要讓人登入維運，可以評估改用 Session Manager，省去發放與回收 SSH Key 的工作。

## 參考資料

1. [Run commands when you launch an EC2 instance with user data input](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/user-data.html)
2. [How do I add new user accounts with SSH access to my EC2 instance using cloud-init and user data?](https://repost.aws/knowledge-center/ec2-user-account-cloud-init-user-data)
3. [AWS User Data Script to create users when launching an Ubuntu server EC2 instance](https://gist.github.com/vasansr/db7911b555f9556737694df26596ab1f)
