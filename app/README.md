# Firebreak app

Next.js 16 + Tailwind 4 + `motion`. Three pages: **Product** (`/`), **Discover** (`/discover`, with the follow flow), **My account** (`/account`, with the escape hatch).

```
cd app && npm install && npm run dev      # http://localhost:3000
npm run build && npm start                # production
```

- Look: near-black with a deep-green glow, mint `#22f2c4` accent, ink `#0D0C22`, Mona Sans (variable, OFL, `ss01`), thin grid lines, glass cards.
- Motion: opacity/transform only (GPU), a shared sliding nav pill, scroll-reveal once, a re-mounting page template for route changes, `prefers-reduced-motion` respected.
- Data: `lib/demo.ts` (clearly labelled "demo data" in the UI). Codes and names in it are the guard's own (docs/03).
- Nothing is signed or sent. The follow flow ends at a review step; the sign button is disabled until a wallet adapter is wired.

## Credits
- Mona Sans: GitHub, SIL Open Font License 1.1.
- Photos (Pexels, free licence, tinted green in CSS): `public/img/devices.jpg` (pexels.com/photo/dark-trading-screen-with-cryptocurrency-charts-38375326), `public/img/chart.jpg` (pexels.com/photo/financial-chart-analysis-on-dark-background-38782895).
- Logos in `public/logos`: BTC, ETH, SOL from `cryptocurrency-icons` (CC0); NVIDIA and Tesla from Simple Icons (CC0 files; the marks are trademarks of their owners and are used only to identify the market); the gold bar is drawn in-house. Firebreak is not affiliated with any of them.
