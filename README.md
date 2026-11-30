<div align="center">

# Aptly

[![npm version](https://img.shields.io/npm/v/aptly)](https://www.npmjs.com/package/aptly)
[![npm downloads](https://img.shields.io/npm/dm/aptly)](https://www.npmjs.com/package/aptly)
[![MIT license](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/abruption/aptly/blob/main/LICENSE)

**Model and reasoning recommendations for subagents, powered by the OpenAI Decisions API.**

**한국어** · [English](README.en.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

</div>

Claude Code·Codex에는 서브에이전트 모델과 추론 강도를, Antigravity CLI에는 모델과 실행 티어를 추천합니다. 작업 요약을 OpenAI Decisions API로 보내며, 명시한 모델·추론 강도·실행 권한은 보존합니다.

## 빠른 시작

Node.js **24 이상**, Claude Code 또는 Codex, OpenAI API 키가 필요합니다.

```sh
npm install -g aptly@latest --allow-scripts=aptly
aptly set default
aptly set env OPENAI_API_KEY
```

`set default`에서 전송 범위를 선택하고 API 키는 숨김 입력으로 등록합니다. 호스트를 재시작한 뒤 **Codex는 `/hooks`에서 새 Hook을 검토·승인**하십시오. [설치·설정 확인](docs/guide/ko/installation.md#guide-verify-setup)에서 등록 상태를 점검할 수 있습니다.

Antigravity CLI는 [워크스페이스 설정 안내](docs/guide/ko/advanced.md#guide-antigravity-advisory)를 참고하십시오.

## 업데이트

관련 호스트·MCP·CLI를 중지한 뒤 `aptly update`를 실행하십시오. macOS·Linux에서는 기존 Aptly 소유 등록을 관리형 npx로 전환하고, Windows에서는 패키지를 갱신합니다. 0.1.21에서 올리는 경우 새 CLI로 `aptly update`를 한 번 더 실행하십시오. 변경된 Codex Hook을 `/hooks`에서 승인하고 호스트를 재시작하십시오. [업데이트 안내](docs/guide/ko/installation.md#guide-package-updates)

## 문서

- [사용 가이드](docs/guide/ko.md): 설정·자동 추천·예산·통계·문제 해결
- [모델 후보 설정](docs/guide/ko/configuration.md#guide-models-and-environment)
- [전송 범위](docs/guide/ko/transmission.md): Decisions API에 보내는 정보
- [비용 실측](docs/guide/ko/benchmarks.md) — README 검토 과제 하나를 조건별로 3회씩 실행했습니다. 명시적 MCP 추천을 사용했을 때 서브에이전트 검토와 Decisions 분류의 Standard API 환산 비용이 약 52~58% 낮았습니다.
