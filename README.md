# 【WHITE SCORPION × bis】W Queen決定戦！ランキング推移トラッカー

SHOWROOM特別企画「【WHITE SCORPION × bis】W Queen決定戦！」（2026/12/21 17:00 〜 2026/12/31 19:59 JST）のランキングデータを15分ごとに自動記録し、**毎時・毎日・15分ごとの上昇量**と**累計ポイント推移**を可視化するダッシュボードです。

## 主な機能
- **Cute部門 / Cool部門** の切り替え（公式公開API `gift_ranking/1381`, `1382` を自動取得）
- **15分ごとの自動記録**（GitHub Actions により PC の電源オフ中も24時間稼働）
- **リアルタイム補完**（画面を開くとブラウザからも最新APIを直接取得・60秒ごとに自動更新）
- **グラフ表示**
  - 毎時の上昇量（並列棒 / 積み上げ棒 / 折れ線）
  - 毎日の上昇量（日別棒グラフ ＋ 日別クロス集計表）
  - 15分ごとの上昇量（配信中の動きを把握）
  - 累計ポイント推移
- メンバー絞り込みチップ・CSVダウンロード機能

## 構成
- `scripts/fetch_ranking.py`: SHOWROOM API から最新ランキングを取得して `docs/data/history.json` / `docs/data/latest.json` に保存
- `.github/workflows/fetch-ranking.yml`: 15分ごとに自動実行し、データ更新をコミット＆プッシュ
- `docs/`: GitHub Pages 公開用ダッシュボード（`index.html`, `style.css`, `app.js`, `data/`）
