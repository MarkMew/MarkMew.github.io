---
layout: post
title: "Do Engineers Still Need Software Engineering Fundamentals in the AI Era?"
image: https://fastly.picsum.photos/id/294/1200/630.jpg?hmac=pRqnRvsg1Jx7HUftdoScJF5VbkTj38dHcrfhsMojJs0
description: "Do engineers still need software engineering fundamentals in the AI era? Yes. AI speeds up coding, but shipping compliant systems still requires solid fundamentals to write precise prompts and verify AI output."
author: Mark_Mew
category: Opinion
tags: [AI]
keywords: [AI, Generative AI]
lang: en
date: 2026-12-14
---

In short: in the AI era, engineers still need to learn software engineering and development fundamentals. AI lowers the barrier to writing code, but it cannot replace understanding and judgment of the system.

About six months ago, I wrote an article, [Will AI Replace Me?](/en/posts/will-ai-replace-me/), about whether AI would replace engineers.

Since the AI wave began, we have gone through the eras of prompt engineering, knowledge base integration, deep reasoning, and AI agents. Recently, some companies have even moved to replace development with AI entirely, entering a "fully AI-driven development" era.

Yet few people point out that engineers still need to strengthen their fundamentals. These fundamentals are not about learning harnesses or setting boundaries for AI to follow. They mean continuously deepening professional knowledge, so you can write precise prompts, judge whether AI output is correct, and ultimately build systems that meet standards and can go live.

Below, I give two examples of why these fundamentals still matter.

## Vibe Coding by Everyday Users

### Background

AI development not only makes engineers more capable, it also lets everyday users who don't know how to code quickly build the small tools they need.

Some companies encourage employees to solve problems themselves, and are even willing to buy AI tools so users can build their own tools to handle work tasks.

Word processing is one of the tasks everyday users encounter most. Checking typos and formatting often takes a lot of effort, so once users finish building a tool on their own computer, they ask the IT department to help put it live.

### Setbacks

#### Git

For engineers, using Git for version control and deploying automatically after each commit is entirely routine. For everyday users, it is not.

Each time they change the code and refresh the page, the screen updates. They don't understand why they need to run a command before the change actually takes effect.

#### No Office Word

The target deployment environment usually doesn't have Office installed. Large companies typically buy Microsoft 365 (O365) licenses for employees, and only purchase Office OEM licenses when necessary. These OEM licenses are mostly bought for production-line machines that need to work offline. That does not mean they can be used freely for small tools whose business value hasn't been confirmed.

#### Repeated Setbacks

They can't understand why the company says it can help with deployment, yet can't provide the same runtime environment as their own laptop. Full of confidence that they had built a useful tool, they run straight into the automatic door before they even get out of the building.

### How Engineers and Everyday Users Differ

Engineers look for a programming language library, use it to parse the file contents, and then process them. They don't have AI call the Office installed on the computer, or ask AI to operate Office directly.

For a more concrete example: to edit a video quickly, engineers usually don't prepare another computer, install Adobe Premiere, and buy an After Effects license. Instead, they use a programming language together with ffmpeg.

## Deploying SonarQube on a Sub-path

### Saving Costs by Merging ALBs

When each low-traffic system has its own ALB, the fixed hourly charges add up. While working through [AWS Cost Optimization in Practice: From Resource Inventory to Savings Plans](/en/posts/aws-cost-optimization/), I decided to try merging one or two of the tools.

### Limited Sub-path Support

SonarQube supports sub-paths quite well. It only requires a config change or an extra proxy.

However, there is no guarantee that other systems connecting to SonarQube won't run into problems.

Some open-source tools don't fully support sub-paths on a domain. For example, Uptime Kuma has very poor sub-path support and needs many modifications before it works properly.

### ALB Rules Support Host Matching

After looking into it, I found that ALB rules support host-based matching. Multiple CNAME records can point to the same DNS name, and the rules route requests to different targets based on the hostname. Sub-paths are more intuitive, and a shared DNS name also makes it clear the services belong to one toolset. But in most cases, I recommend deploying each service on its own host. Using sub-paths isn't impossible, but after deployment, other problems may surface when the service runs.

## Conclusion

AI can quickly write configuration files and generate deployment scripts, but it cannot make the trade-offs behind those settings for us. Many of the problems everyday users run into come from not understanding the runtime environment and the deployment process. Engineers need to know when to use a sub-path, when to use a dedicated host, and what risks come with merging resources.

So the fundamentals of the AI era are not about out-coding AI. They are about being able to read what AI produces, ask the right questions, and take responsibility for the system that finally goes live. That is why I believe that even with AI, engineers still need to learn software engineering.
