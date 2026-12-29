# AREDL Thumbnails

This repository generates the thumbnails used on the AREDL V3 site frontend and publishes them to Cloudflare R2

This uses base thumbnails from the [Levels thumbnails geode mod](https://levelthumbs.prevter.me/).  
R2 (https://thumbnails.aredl.net) stores:

- For each level that's on AREDL :
    - A full version of the thumbnail in /levels/full
    - A "card" version of the thumbnail, which is the thumbnail cropped horizontally around the center of it, to be used in the different profile pages on the AREDL V3 frontend, in /levels/cards
- For each pack that's on AREDL, a thumbnail made of this pack's tier color, and of each level's thumbnail that is part of this pack, in /packs

A github action runs regularly to update levels and packs thumbnails based on current AREDL data.
