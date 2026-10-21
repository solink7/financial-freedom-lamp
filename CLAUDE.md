# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 启动与运行

```bash
./run.sh                              # 一键：创建 venv + 装依赖 + uvicorn --reload + 打开浏览器
# 或手动：
source .venv/bin/activate
uvicorn backend.main:app --host 127.0.0.1 --port 8766 --reload
```

注入演示数据（会清空现有交易）：
```bash
.venv/bin/python backend/seed_demo.py
```

## 架构

单机本地应用，无前端构建步骤。

- **backend/main.py** — 整个后端：FastAPI app + SQLite 持久化 + 核心计算（`compute_stats`）+ 静态文件服务。DB schema 通过 inline migration 演进。
- **frontend/** — 纯 vanilla JS SPA，由后端 StaticFiles 直接托管：
  - `app.js` — UI 状态机 + API 网关 + 仪式编排（IIFE）
  - `grid.js` — Canvas 人生方格渲染引擎 + Web Audio 仪式音合成，暴露 `window.LifeGrid` / `window.Starfield` / `window.RitualAudio`
  - `index.html` / `style.css` — 结构与视觉
- **data/ledger.db** — SQLite 数据库，自动创建，已 gitignore

## 设计契约

`设计方案.md` 是 API 接口、数学模型、动画规格的 single source of truth。变更接口或动画规格前先改该文档。

- `README.md` — 项目简介、启动方式、详细文档与许可证入口。
- `LICENSE` — AGPL-3.0 完整许可文本。

## API 端点

- `GET /api/state` — 全量状态（settings + stats + 最近 50 笔交易）
- `POST /api/settings` — 设置出生日期、目标年龄、初始资产等
- `POST /api/transactions` — 新增交易，返回 delta + animation hint
- `DELETE /api/transactions/{id}` — 删除交易
- `GET /api/transactions?limit=&offset=` — 分页查询
- `GET /api/docs` — Swagger UI

## 核心计算（backend/main.py:compute_stats）

```
avg_daily_expense = total_expense / tracking_days
freedom_days_bought = floor(initial_assets / avg) + floor(net_savings / avg)
lit_count = min(freedom_days_bought, future_cells)
```

支持手动覆盖 `tracking_days_override` 和 `avg_daily_expense_override`（> 0 生效）。
