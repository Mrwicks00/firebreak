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
