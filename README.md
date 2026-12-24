# Capital City: the map

The world of the game Capital City as a 3D map in the browser: https://inter1oper.github.io/capital-city-map/

Drag to move, scroll to zoom to the cursor, right-drag to turn and tilt. Search for a place or a street, change the time of day,
or click anywhere to read where you are. "Keys and gestures" on the page lists the rest. It needs WebGL 2 (a current Chrome,
Edge, Safari or Firefox).

The page and the files in `data/` are made from the game's own files by a script, and are replaced whenever the game's map
changes. Changes made here by hand are overwritten.

The world is fiction. It is built on real map data of the Washington area, moved, cut, reshaped and renamed. Do not use it to
find your way.

## Sources and licences

- Roads, buildings, land use: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. The files in `data/` that come from it
  (`b/`, `bl/`, `decks.bin.gz`, `labels.json`, `streets.json.gz`, `transit.json`) are available under the
  [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
- Buildings: City of Alexandria GIS (CC0); DC GIS ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), changed.
- Terrain: USGS 3D Elevation Program (public domain), changed.
- [three.js](https://threejs.org) (MIT) and earcut (ISC), in `vendor/three` with their licences.
- Everything else, the page and the names and places of the game among it, belongs to the makers of Capital City.
