---
layout: post
title: "Java での文字列処理"
description: "Java における文字列比較、null 安全な処理、空白判定、よく使う文字列操作を整理します。従来の StringUtils と、現代の JDK 標準メソッドによる書き方を比較します。"
author: Mark_Mew
categories: [Java]
tags: [Java, String, StringUtils, Apache Commons Lang]
keywords: [Java 文字列, NullPointerException, String.join, StringUtils, Apache Commons Lang3, Java 11, Java 8]
lang: ja
date: 2026-12-04
last_modified_at: 2026-12-19
---

**Java で文字列の内容を比較するときは `==` ではなく `equals()` を使い、変数が `null` になりうる場合は `Objects.equals(a, b)` を使えば NullPointerException を避けられます。** `==` は参照（メモリ上の位置）を比較するため、リテラルがたまたま String Pool の同じオブジェクトを指しているときにしか「使えるように見え」ません。Java 8 以降、JDK には `String.join`（Java 8）、`Objects.requireNonNullElse`（Java 9）、`isBlank`、`strip`、`repeat`、`lines`（Java 11）、`formatted`（Java 15）などの標準メソッドが追加されており、新規プロジェクトでは追加ライブラリが不要なことがほとんどです。Apache Commons Lang3 の `StringUtils` は `null` に寛容なので、すでに導入済みのプロジェクト、Java 11 以上に上げられない既存システム、null 安全な判定を多用するコードでは今でも有用です。

文字列処理はどのプログラミング言語でもよく出てくるテーマです。Java は記述が冗長だと言われることが多く、変数がすべて静的型付けであることに加え、文字列の扱いも少し面倒です。うっかりすると NullPointerException が発生し、プログラムが止まってしまうこともあります。以下では、Java での文字列比較、`==` を使えない理由、JDK 標準のよく使う文字列メソッド、そして以前のプロジェクトで使われてきた StringUtils と現代的な書き方の対応を順に説明します。

## 1. Java での文字列比較

Java では通常、`.equals()` メソッドで文字列を比較します。`.equals()` は String が持つメソッドなので、文字列が `null` の場合に呼び出すと `NullPointerException` が発生します。

一般的な文字列比較：

```java
String s1 = "foo";
String s2 = "bar";
s1.equals(s2);   // false
```

`NullPointerException` が発生する比較：

```java
String s1 = null;
String s2 = "bar";
s1.equals(s2);   // NullPointerException
```

## 2. なぜ == を使ってはいけないのか

Java において `==` は文字列の「値」を比較するのではなく、「メモリ上の参照」を比較します。

Java は `==` を文字列の内容比較に変更していません。主な理由は、`==` がすべてのオブジェクトに対して参照比較として統一的に定義されているためです。これは言語の基本的な意味づけであり、文字列だけ特別な動作にすると、言語の一貫性が損なわれ、既存のコードの互換性も壊れてしまいます。そのため `==` は今後も参照を比較します。つまり、2 つの変数が同じメモリ上のオブジェクトを指しているかどうかを判定します。

では、なぜ `==` で動いているように見えることがあるのでしょうか。

1. リテラルが偶然 String Pool に入っている場合

```java
String a = "hello";
String b = "hello";
a == b;   // true。どちらも Pool 内の同じオブジェクトを指しているため

String c = "hel" + "lo";   // コンパイル時定数。コンパイラが "hello" に結合する
a == c;   // true

String d = "hel";
String e = d + "lo";       // 実行時に連結され、新しいオブジェクトが生成される
a == e;   // false！
```

リテラルを使ったテストでは「たまたま通る」ことがよくあります。そして本番環境で DB や API からデータが入ってきた途端に不具合が出る。これは典型的な落とし穴です。

2. Java 7 以降、switch で文字列を使える

```java
switch (status) {
    case "ACTIVE" -> ...;
    case "INACTIVE" -> ...;
}
```

見た目は直接比較しているように見えますが、コンパイラは内部で `hashCode()` と `equals()` を使って実装しており、`==` は使われていません。（なお、`status` が `null` の場合は NPE が発生します。Java 21 のパターンマッチング switch では `case null` と書くことができます。）

3. Kotlin では == が equals にあたる

チームで Kotlin を使っている場合や、Kotlin のコードを見たことがある場合は、Kotlin では `==` が `equals()` を呼び出し、参照比較は `===` で行うことをご存じかもしれません。ただし、それは Kotlin の話であり、Java ではありません。

## 3. Java 標準で提供されている主な文字列処理

### null 安全な比較

```java
Objects.equals(a, b); // Java 7
```

`Objects.equals(a, b)` は、まず `a` が `null` かどうかを判定します。両方が `null` の場合は `true` を返すため、NullPointerException は発生しません。

### リストを文字列に結合する

```java
String.join(",", list); // Java 8
```

> 似た方法として、String の split でいったん配列に分割し、`Arrays` を使って配列を `List` に変換する書き方もあります：
> `List<String> list = Arrays.asList(s.split(","));`
> `Arrays.asList()` は Java 1.2 で登場し、
> `.split(",")` は Java 1.4 で登場したため、`Arrays.asList()` より少し後になります。
> また、`List<String>` のようなジェネリクスは Java 5 で登場しました。
> 古い Java バージョンのシステムを保守する場合は、対象バージョンでその機能が使えるかを確認してください。
{: .prompt-info}

Stream の処理の中で結合する場合は、`Collectors.joining` を使えます。

```java
list.stream().collect(Collectors.joining(",")); // Java 8
```

### null をデフォルト値に置き換える

```java
Objects.requireNonNullElse(s, ""); // Java 9
```

### 空白かどうかの判定

Java 11 で、空白判定を行うメソッドが標準で用意されました。文字列が `"   "` のように空白だけで構成されていても判定できますが、文字列自体は `null` であってはいけません。

```java
s.isBlank(); // Java 11。ただし s は null であってはいけない
```

> `isEmpty()` は Java 6 からあり、文字列の長さが 0 かどうかを判定します。
> `isBlank()` が登場するまでには、かなり時間がかかりました。
{: .prompt-info}

### 先頭と末尾の空白を取り除く

```java
s.strip(); // Java 11
```

> `trim()` は Java 1.0 からあり、文字列の先頭と末尾の空白を取り除きます。
> ただし処理するのは ASCII の空白（U+0020 以下の文字）だけです。
> 全角スペースは取り除かれないため、全角スペースも扱う場合は `strip()` の使用をおすすめします。
{: .prompt-info}

### 文字列の繰り返し

```java
"ab".repeat(3); // Java 11。結果は "ababab"
```

### 行ごとに分割する

```java
"a\nb\nc".lines().forEach(System.out::println); // Java 11
```

`lines()` は改行記号（`\n`、`\r`、`\r\n`）で文字列を分割し、`Stream<String>` を返します。複数行のテキストを 1 行ずつ処理したい場合に適しており、自分で `split("\n")` と書いて Windows の `\r\n` を気にする必要がありません。

### 文字列の書式化

```java
"Hello, %s!".formatted("Mark"); // Java 15。結果は "Hello, Mark!"
```

`formatted()` は `String.format(...)` のインスタンスメソッド版です。読みやすく、テキストブロックとの組み合わせにも向いています。

## 4. 以前の Java プロジェクトでは文字列をどう扱っていたか

Spring Boot は 2018 年ごろから従来の構成を大きく置き換え始め、Java バックエンドの主流フレームワークになりました。
それ以前は Spring MVC が一般的で、おおむね 2010 年から 2016 年ごろのことです。
さらにさかのぼると、Spring + Struts 2 + Hibernate の SS2H の時代がありました。

Java 8 は 2014 年にリリースされ、その後、多くの企業システムで長期サポート版として使われ続けました。

では、以前のプロジェクトでは文字列の比較や処理をどうしていたのでしょうか。

まさか、すべてのプロジェクトで毎回一から書いていたわけではないですよね。

ここで登場するのが、Apache の初期のプロジェクトである `StringUtils` です。

### Apache Commons Lang3 StringUtils

[Apache Commons Lang](https://commons.apache.org/proper/commons-lang/) は、Apache Software Foundation が提供する Java のユーティリティライブラリです。その中の `org.apache.commons.lang3.StringUtils` は、文字列処理に特化したクラスです。最大の特徴は、**すべてのメソッドが null に対して安全**であることです。`null` を渡しても NullPointerException は発生しません。

Maven での追加方法（最新の安定版を使用してください）：

```xml
<dependency>
    <groupId>org.apache.commons</groupId>
    <artifactId>commons-lang3</artifactId>
    <version>最新バージョン</version>
</dependency>
```

よく使うメソッドの例：

```java
import org.apache.commons.lang3.StringUtils;

StringUtils.isBlank(null);                 // true。null も空白も blank とみなす
StringUtils.isBlank("   ");                // true
StringUtils.isNotBlank("foo");             // true
StringUtils.isEmpty("");                   // true。null または長さ 0 かどうかだけを判定する
StringUtils.equals(null, null);            // true
StringUtils.defaultString(null);           // ""
StringUtils.defaultIfBlank("  ", "N/A");   // "N/A"
StringUtils.strip("  abc  ");              // "abc"
StringUtils.repeat("ab", 3);               // "ababab"
StringUtils.join(list, ",");               // list を "," で結合する
StringUtils.substringBetween("[abc]", "[", "]"); // "abc"
StringUtils.abbreviate("Hello World", 8);  // "Hello..."
```

### 今でも StringUtils を使うべき場面

- プロジェクトにすでに commons-lang3 が入っている場合は、そのまま使い続ければ十分です。置き換えるためだけに大量のコードを書き直す必要はありません。
- Java 8 以前を対象とするプロジェクト、または Java 11 以上にアップグレードできない古いプロジェクトを保守する場合。
- チームが `isBlank` や `isEmpty` のような null 安全な書き方に慣れていて、防御的な null チェックを減らしたい場合。

### StringUtils と Java 標準機能の比較

| 要件 | 従来の StringUtils | 現在の JDK 標準 |
| --- | --- | --- |
| null 安全な比較 | `StringUtils.equals(a, b)` | `Objects.equals(a, b)`（Java 7） |
| null または空文字列の判定 | `StringUtils.isEmpty(s)` | `s == null \|\| s.isEmpty()`（Java 6。s が null でない場合のみ `isEmpty()` を直接呼べる） |
| 空白判定 | `StringUtils.isBlank(s)` | `s.isBlank()`（Java 11。ただし s は null であってはいけない） |
| 先頭と末尾の空白を取り除く | `StringUtils.strip(s)` | `s.strip()`（Java 11） |
| 文字列の繰り返し | `StringUtils.repeat("ab", 3)` | `"ab".repeat(3)`（Java 11） |
| 結合 | `StringUtils.join(list, ",")` | `String.join(",", list)`（Java 8） |
| null をデフォルト値に置き換える | `StringUtils.defaultString(s)` | `Objects.requireNonNullElse(s, "")`（Java 9） |
| 空白のときにデフォルト値を使う | `StringUtils.defaultIfBlank(s, "N/A")` | `(s == null \|\| s.isBlank()) ? "N/A" : s`（Java 11） |

要するに、**新しいプロジェクトでは JDK の標準メソッドを優先**して依存関係を減らし、**古いプロジェクトや null 安全なチェックを多用する場合**は、StringUtils も今なお実用的な選択肢です。

## まとめ

Java の文字列処理は、次の要点にまとめられます。

1. **内容の比較には `equals()` を使い、`==` は使わない。** 変数が `null` である可能性がある場合は、`Objects.equals()` または StringUtils の対応するメソッドを使いましょう。
2. **Java 8 以降の各バージョンでは、標準のメソッドが大幅に追加されました。** `String.join`、`isBlank`、`strip`、`repeat`、`lines`、`formatted` などがあり、一般的な用途であれば追加のライブラリは不要です。
3. **StringUtils は初期の Java エコシステムで重要なツールでした。** その用途を理解しておくと、古いプロジェクトのコードを読むときや、null 安全な処理が必要なときに役立ちます。
4. **バージョンの互換性に注意しましょう。** 古いシステムを保守する場合は、まず JDK のバージョンを確認してから、どの書き方を使うかを決めてください。

## 参考

- [Java SE 21 API: String](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/String.html)
- [Java SE 21 API: Objects](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/Objects.html)
- [JEP 441: Pattern Matching for switch](https://openjdk.org/jeps/441)
- [Apache Commons Lang](https://commons.apache.org/proper/commons-lang/)
