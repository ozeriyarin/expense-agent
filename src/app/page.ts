// The dashboard's HTML shell and style (spec v14 D6); the script is built from web/ into dist/web/.

export const PAGE_HTML = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>דשבורד</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<link rel="stylesheet" href="/app/style.css">
<script type="module" src="/app/main.js"></script>
</head>
<body>
<nav id="tabs"></nav>
<main id="view"><p class="hint">טוען…</p></main>
</body>
</html>
`;

export const PAGE_CSS = `
:root {
  --bg: var(--tg-theme-bg-color, #fff);
  --text: var(--tg-theme-text-color, #111);
  --hint: var(--tg-theme-hint-color, #888);
  --accent: var(--tg-theme-button-color, #2a7de1);
  --accent-text: var(--tg-theme-button-text-color, #fff);
  --card: var(--tg-theme-secondary-bg-color, #f2f2f5);
  --good: #2e9d5b;
  --bad: var(--tg-theme-destructive-text-color, #d83b3b);
  --save: #e08a1e;
}
* { box-sizing: border-box; }
body { margin: 0; padding: 8px 12px 24px; background: var(--bg); color: var(--text); font: 15px/1.4 system-ui, sans-serif; }
button, select { font: inherit; color: inherit; }
#tabs { display: flex; gap: 6px; position: sticky; top: 0; background: var(--bg); padding: 4px 0 8px; z-index: 1; }
#tabs button, .picker button { flex: 1; border: 0; border-radius: 8px; padding: 8px 4px; background: var(--card); }
#tabs button.on, .picker button.on { background: var(--accent); color: var(--accent-text); }
.picker { display: flex; gap: 6px; margin: 4px 0 10px; }
.picker select { flex: 2; border: 0; border-radius: 8px; padding: 8px; background: var(--card); }
.picker .picker { flex: 1; margin: 0; }
.hint { color: var(--hint); font-size: 13px; margin: 6px 0; }
.neg { color: var(--bad); }
.pos { color: var(--good); }
.chart { width: 100%; height: auto; display: block; }
.axis { stroke: var(--hint); stroke-width: 1; }
.tick { fill: var(--hint); font-size: 9px; }
.s0 { fill: var(--accent); stroke: var(--accent); }
.s1 { fill: var(--good); stroke: var(--good); }
.s2 { fill: var(--save); stroke: var(--save); }
.s3 { fill: var(--hint); stroke: var(--hint); }
.line { fill: none; stroke-width: 2; }
.line.s3 { stroke-dasharray: 4 3; }
.dot { stroke: none; }
.tap { cursor: pointer; }
.legend { display: flex; flex-direction: row-reverse; gap: 14px; justify-content: center; font-size: 13px; margin: 4px 0 10px; }
.legend .k { fill: none; stroke: none; }
.legend .k::before { content: ""; display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-inline-end: 4px; background: currentColor; vertical-align: middle; }
.legend .s0 { color: var(--accent); } .legend .s1 { color: var(--good); } .legend .s2 { color: var(--save); } .legend .s3 { color: var(--hint); }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { padding: 6px 4px; text-align: start; border-bottom: 1px solid var(--card); white-space: nowrap; }
th { color: var(--hint); font-weight: normal; }
.list { display: flex; flex-direction: column; gap: 4px; }
.row { display: flex; gap: 8px; align-items: center; width: 100%; border: 0; border-radius: 8px; padding: 10px; background: var(--card); text-align: start; }
.row.label { background: transparent; border-bottom: 1px solid var(--card); border-radius: 0; padding: 8px 10px; }
.grow { flex: 1; }
.sub { padding-inline-start: 12px; }
.charges { padding: 4px 8px 8px; }
.charge { display: flex; gap: 8px; font-size: 13px; padding: 3px 0; }
.budget { padding: 6px 0; }
.budget .row { background: transparent; padding: 2px 0; }
.budget.label { padding-inline-start: 14px; font-size: 14px; }
.meter { width: 100%; height: 6px; display: block; }
.meter .track { fill: var(--card); }
.meter .good { fill: var(--good); }
.meter .bad { fill: var(--bad); }
`;
