# JACO 3D logo

The chrome JACO wordmark is a real 3D model, not a font effect. `logo.py` draws the four letters as custom extended italic outlines, extrudes them, bevels the edges and gives them a brushed chrome material lit by a banded studio environment and blue rim lights. `glow.py` adds the bloom and lens glints (Blender's compositor glare needs a GPU).

    pip install bpy
    python3 logo.py 3200 1040 64 /tmp/logo/final.png
    python3 glow.py /tmp/logo/final.png /tmp/logo/final_glow.png /tmp/logo/preview.png

The transparent PNG can be cropped and saved as `public/link/jaco-logo.webp` (1200 px wide) for the site.
