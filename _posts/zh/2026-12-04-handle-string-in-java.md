---
layout: post
title: "Java 中的字串處理"
description: "整理 Java 字串比較、null 安全處理、空白判斷與常用字串操作，並比較早期 StringUtils 與現代 JDK 原生寫法。"
author: Mark_Mew
categories: [Java]
tags: [Java, String, StringUtils, Apache Commons Lang]
keywords: [Java String, NullPointerException, String.join, StringUtils, Apache Commons Lang3, Java 11, Java 8]
lang: zh-TW
date: 2026-12-04
last_modified_at: 2026-12-19
---

**Java 比較字串內容要用 `equals()`，不要用 `==`；如果變數可能是 `null`，改用 `Objects.equals(a, b)`，才不會丟出 NullPointerException。** `==` 比較的是參考（記憶體位置），只有字面值剛好都在 String Pool 時才會「看起來可以用」。Java 8 之後，JDK 補上了許多原生方法，例如 `String.join`（Java 8）、`Objects.requireNonNullElse`（Java 9）、`isBlank`、`strip`、`repeat`、`lines`（Java 11）與 `formatted`（Java 15），新專案多半不必再額外引入函式庫。Apache Commons Lang3 的 `StringUtils` 對 `null` 友善，仍適合已經引入它的專案、無法升級到 Java 11 以上的舊系統，或需要大量 null 安全判斷的情境。

程式語言中，字串處理是很常見問題，Java 常被認為是語法較為繁瑣的程式語言，主要不僅變數都是強型別，在字串處理上也比較麻煩，一不小心就會因為 NullPointerException，導致程式中斷。以下依序說明 Java 怎麼比較字串、為什麼不能用 `==`、JDK 原生的常用字串方法，以及早期專案常用的 StringUtils 與現代寫法的對照。

## 一、Java 怎麼做字串比較

Java 通常是使用 `.equals()` 函式做字串比較，`.equals()` 是內建於字串的函式，也因為內建於函式，所以字串如果是 `null`，則會造成 `NullPointerException`。

常見的字串比較

```java
String s1 = "foo";
String s2 = "bar";
s1.equals(s2);   // false
```

會發生 `NullPointerException` 的比較方式

```java
String s1 = null;
String s2 = "bar";
s1.equals(s2);   // NullPointerException
```

## 二、為什麼不能用 ==

`==` 在 Java 中，意義上不是比較字串的`值`，而是比較`記憶體位置`。

Java 至今都沒有把 `==` 改為比較字串內容，主要是因為 `==` 對所有物件都統一定義為比較參考，這個規則是語言的基本語意，若改成只對字串特別處理，會造成語言行為不一致，也會破壞既有程式碼的語意與相容性。所以 `==` 永遠都是比較參考，也就是字串在記憶體的位置。

為什麼會覺得 == 好像可以用

1. 字面值剛好在 String Pool 裡

```java
String a = "hello";
String b = "hello";
a == b;   // true，因為兩個都指向 Pool 裡同一個物件

String c = "hel" + "lo";   // 編譯期常數，編譯器直接合併成 "hello"
a == c;   // true

String d = "hel";
String e = d + "lo";       // 執行期才串接，產生新物件
a == e;   // false！
```

寫測試時用字面值常常「剛好會過」，上線後資料從 DB 或 API 進來就出錯，這是最經典的陷阱。

2. Java 7 起 switch 支援字串

```java
switch (status) {
    case "ACTIVE" -> ...;
    case "INACTIVE" -> ...;
}
```

寫起來很像直接比較，但編譯器底層是用 hashCode() 加 equals() 實作，不是 ==。（另外要注意 status 為 null 時會丟 NPE；Java 21 的 pattern matching switch 可以寫 case null。）

3. Kotlin 的 == 就是 equals

如果團隊有用 Kotlin，或是看過 Kotlin 的程式碼，在 Kotlin 裡 == 會呼叫 equals()，=== 才是比參考。但這是 Kotlin，不是 Java。

## 三、Java 原生提供哪些常用字串處理方式

### null-safe 比較

```java
Objects.equals(a, b); // Java 7
```

`Objects.equals(a, b)` 會先判斷 `a` 是否為 `null`，兩邊都是 `null` 時回傳 `true`，因此不會丟出 NullPointerException。

### list 合併為字串

```java
String.join(",", list); // Java 8
```

> 與之類似的是 String 使用 split 函式轉成陣列，再使用 `Arrays` 的語法將陣列轉成 `List`
> `List<String> list = Arrays.asList(s.split(","));`
> `Arrays.asList()` 在 Java 1.2 出現，
> `.split(",")` 在 Java 1.4，比 `Arrays.asList()` 晚了一點，
> 但 `List<String>` 這個泛型是 Java 5 才出現，
> 在維護舊版本 Java 系統的時候，可能要注意不同版本能否使用。
{: .prompt-info}

如果是在 Stream 流程中合併，則可以使用 `Collectors.joining`：

```java
list.stream().collect(Collectors.joining(",")); // Java 8
```

### null 轉預設值

```java
Objects.requireNonNullElse(s, ""); // Java 9
```

### 是否為空白

到了 Java 11 才原生支援空白判斷的函式，即使字串中含有多個空白 `"   "`，也可以判斷，但字串不能是 `null`

```java
s.isBlank(); // Java 11，但 s 不能是 null
```

> 早在 Java 6 就出現 `isEmpty()` 的函式，
> 判斷字串長度是否為 0，
> 不過 `isBlank()` 晚了很久才出現。
{: .prompt-info}

### 去頭尾空白

```java
s.strip(); // Java 11
```

> 早在 Java 1.0 就有 `trim()` 函式，
> 去掉字串頭尾的空白，
> 但只處理 ASCII 空白（≤ U+0020 的字元），
> 全型空白不會被處理掉，要處理全形空白，還是建議使用 `strip()`
{: .prompt-info}

### 重複字串

```java
"ab".repeat(3); // Java 11，結果為 "ababab"
```

### 依行切割

```java
"a\nb\nc".lines().forEach(System.out::println); // Java 11
```

`lines()` 會依換行符號（`\n`、`\r`、`\r\n`）切割字串，並回傳 `Stream<String>`，適合用來逐行處理多行文字，不需要自己寫 `split("\n")` 並擔心 Windows 的 `\r\n`。

### 格式化字串

```java
"Hello, %s!".formatted("Mark"); // Java 15，結果為 "Hello, Mark!"
```

`formatted()` 等同於 `String.format(...)` 的實例版本，寫起來比較直觀，也適合搭配 Text Block 使用。

## 四、早期 Java 都怎麼處理字串的

Springboot 約在 2018 年前後開始大量取代傳統架構，成為 Java 後端的主流框架，
早期還是使用 Spring MVC，主要是 2010 - 2016 年的事情，
再往前推是 SS2H，也就是 Spring + Struts 2 + Hibernate 的時代。

Java 8 於 2014 年發布，之後成為大量企業專案長期使用的版本。

那早期專案是怎麼做字串比較或是字串處理的？

總不可能每個專案都自己手刻吧？

這時候就不得不提 Apache 早期的專案 `StringUtils`

### Apache Commons Lang3 StringUtils

[Apache Commons Lang](https://commons.apache.org/proper/commons-lang/) 是 Apache 基金會提供的 Java 工具函式庫，其中 `org.apache.commons.lang3.StringUtils` 專門處理字串。它的最大特色是**所有方法都對 `null` 友善**，傳入 `null` 不會丟出 NullPointerException。

引入方式（Maven，版本請使用目前最新的穩定版）：

```xml
<dependency>
    <groupId>org.apache.commons</groupId>
    <artifactId>commons-lang3</artifactId>
    <version>最新版本</version>
</dependency>
```

常用方法範例：

```java
import org.apache.commons.lang3.StringUtils;

StringUtils.isBlank(null);                 // true，null 與空白都視為 blank
StringUtils.isBlank("   ");                // true
StringUtils.isNotBlank("foo");             // true
StringUtils.isEmpty("");                   // true，只判斷是否為 null 或長度為 0
StringUtils.equals(null, null);            // true
StringUtils.defaultString(null);           // ""
StringUtils.defaultIfBlank("  ", "N/A");   // "N/A"
StringUtils.strip("  abc  ");              // "abc"
StringUtils.repeat("ab", 3);               // "ababab"
StringUtils.join(list, ",");               // 將 list 以 "," 合併
StringUtils.substringBetween("[abc]", "[", "]"); // "abc"
StringUtils.abbreviate("Hello World", 8);  // "Hello..."
```

### 什麼時候還是該用 StringUtils

- 專案已經引入 commons-lang3，直接沿用即可，不必為了替換而改寫大量程式碼。
- 需要維護 Java 8 以前、或是無法升級到 Java 11 以上的舊專案。
- 團隊習慣 `isBlank`、`isEmpty` 這類「null 安全」的寫法，希望減少防禦性判斷。

### StringUtils 和 Java 原生語法的比較

| 需求 | 早期 StringUtils | 現在 JDK 原生 |
| --- | --- | --- |
| null-safe 比較 | `StringUtils.equals(a, b)` | `Objects.equals(a, b)`（Java 7） |
| 是否為 null 或空字串 | `StringUtils.isEmpty(s)` | `s == null \|\| s.isEmpty()`（Java 6，s 不能是 null 時才能直接用 `isEmpty()`） |
| 是否為空白 | `StringUtils.isBlank(s)` | `s.isBlank()`（Java 11，但 s 不能是 null） |
| 去頭尾空白 | `StringUtils.strip(s)` | `s.strip()`（Java 11） |
| 重複字串 | `StringUtils.repeat("ab", 3)` | `"ab".repeat(3)`（Java 11） |
| 合併 | `StringUtils.join(list, ",")` | `String.join(",", list)`（Java 8） |
| null 轉預設值 | `StringUtils.defaultString(s)` | `Objects.requireNonNullElse(s, "")`（Java 9） |
| 空白時給預設值 | `StringUtils.defaultIfBlank(s, "N/A")` | `(s == null \|\| s.isBlank()) ? "N/A" : s`（Java 11） |

簡單來說，**新專案優先使用 JDK 原生方法**，減少依賴；**舊專案或需要大量 null 安全判斷時**，StringUtils 仍然是實用的選擇。

## 結語

Java 字串處理可以歸納為幾個重點：

1. **比較內容用 `equals()`，不要用 `==`**；若變數可能是 `null`，改用 `Objects.equals()` 或 StringUtils 的對應方法。
2. **Java 8 之後的新版本補上了大量原生方法**，例如 `String.join`、`isBlank`、`strip`、`repeat`、`lines`、`formatted`，大部分常見需求都不需要額外引入函式庫。
3. **StringUtils 是早期 Java 生態的重要工具**，理解它的用途，才能看懂舊專案的程式碼，也能在需要 null 安全時快速選用。
4. 撰寫時注意**版本相容性**，在維護舊系統時先確認 JDK 版本，再決定使用哪一種寫法。

## 參考

- [Java SE 21 API — String](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/String.html)
- [Java SE 21 API — Objects](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/Objects.html)
- [JEP 441: Pattern Matching for switch](https://openjdk.org/jeps/441)
- [Apache Commons Lang](https://commons.apache.org/proper/commons-lang/)
