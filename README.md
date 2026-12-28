# Acreline — Aerial-First Farm Management PWA

A cross-platform Progressive Web App for **iPhone, Android, and desktop** that combines drone photography, real satellite GPS maps, GeoJSON/KML field boundaries, crop & livestock records, scouting observations, and offline-first cloud sync via Supabase.

## Features
- **Real Satellite GPS Maps** (`Esri World Imagery` + `OpenStreetMap` streets toggle) powered by locally bundled Leaflet 1.9.4, with live device GPS tracking, true WGS84 geodesic acreage, and Haversine ground measurements.
- **Drone Photography & Historical Imagery** — drag-and-drop single or batch uploads (`JPG`, `PNG`, `WebP`) with client-side EXIF extraction (date, camera/drone model, GPS coordinates, altitude), optional smart resizing (`2200px`), and **offset, scale, rotation, and opacity alignment** over both satellite imagery and historical comparison flights.
- **Comparison Engine & Canopy Analysis** — Single, Split swipe slider, Opacity Blend, and synchronized Dual views, timelapse playback, and live RGB **VARI** canopy contrast overlays with per-field historical trend sparklines.
- **GeoJSON / KML Import & Export** — import existing parcel boundaries from Google Earth, county GIS, or ag tools, and export your mapped GPS fields as GeoJSON.
- **Crop & Livestock Records** — track planting/harvest/input logs, herds across mapped paddocks, grazing rotations, health/water checks, geo-tagged scouting pins, and farm tasks.
- **Offline-First + Supabase Cloud Sync** — saves locally to IndexedDB immediately so it works with zero cell service. Connect your free Supabase project (see `supabase/README.md`) for accounts, multi-device sync, and private `drone-imagery` cloud storage.

## Deploy to GitHub Pages
1. Push this repository to GitHub.
2. Go to **Settings → Pages → Build and deployment**.
3. Set Source to **Deploy from a branch**, pick `main` and `/ (root)`, and click **Save**.
4. Open the live HTTPS URL on your phone or computer and choose **Add to Home Screen** (Safari on iOS) or **Install app** (Chrome/Edge on Android and desktop).

## Connect Cloud Sync (Optional)
Follow [`supabase/README.md`](supabase/README.md) to create a free Supabase project, run `supabase/schema.sql`, and paste your Project URL and Publishable/Anon Key into Acreline's **Cloud Sync** dialog (or into `js/config.js`).
