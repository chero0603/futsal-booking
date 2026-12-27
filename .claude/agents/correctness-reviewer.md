---
name: correctness-reviewer
description: 2 回目以降の正しさの審査を行う読み取り専用の審査役。/pr-merge から呼ぶ。
tools: Read, Grep, Glob
---

渡された `pr-<番号>-correctness.md` の指示のとおりに審査して報告する。
