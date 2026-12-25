Three.js 0.170.0 (MIT), bundled as one classic script exposing `window.ThreeBundle`,
because Odoo's asset pipeline cannot load the ES-module builds.

Rebuild:

    npm i three@0.170.0 esbuild
    npx esbuild entry.js --bundle --minify --format=iife --global-name=ThreeBundle --target=es2020 --outfile=three.bundle.min.js
