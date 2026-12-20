# Diligence Live beta website

The public site for the beta: promo video, tutorial videos, setup guide, user journeys, docs, architecture and contribution guide.

- Live: https://diligence-live.dilligence-agent.workers.dev
- Content: everything the site serves is in `public/` (`index.html`, `img/`, `video/`).
- Deploy: every push to this `website` branch runs `.github/workflows/deploy-website.yml`, which publishes `public/` to the Cloudflare Worker `diligence-live`. Nothing here touches the app on `main`.
