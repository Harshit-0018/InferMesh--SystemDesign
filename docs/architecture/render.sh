#!/usr/bin/env bash
# From any directory, run bash docs/architecture/render.sh with Graphviz installed.
set -eu
cd "$(dirname "$0")"
for source in *.dot; do
  dot -Tsvg -Gbgcolor='#f5f8fb' -Gpad=.32 -Gnodesep=.38 -Granksep=.58 -Gfontname='DejaVu Sans' -Gfontsize=15 -Gfontcolor='#253f56' \
      -Nshape=box -Nstyle='filled,rounded' -Nmargin='.22,.15' -Ncolor='#b1c8d8' -Nfillcolor='#ffffff' -Nfontcolor='#12314b' -Nfontname='DejaVu Sans' -Nfontsize=14 \
      -Efontname='DejaVu Sans' -Efontsize=12 -Efontcolor='#365467' -Ecolor='#61839a' -Earrowsize=.72 -Epenwidth=1.45 "$source" > "${source%.dot}.svg"
done
