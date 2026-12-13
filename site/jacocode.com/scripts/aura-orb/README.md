# Aura orb (JACO Remote)

The 3D globe on the Call screen and in the status card. It is the Orb from the Aura scene, rebuilt in Blender as a full sphere: network globe with glowing nodes, dotted shell, chrome orbit rings with orbiting beads and a base of rings. It is rendered, not run live, so it looks the same on every phone.

Rebuild (Blender as a Python module, `pip install bpy`, CPU only):

    python3 build.py 560 90 24 /tmp/orb/fr/f_       # 90 frames, 560 px, 24 samples
    for f in /tmp/orb/fr/*.png; do python3 post.py "$f" "/tmp/orb/gl/$(basename "$f")" /tmp/orb/dark.png; done
    ffmpeg -framerate 30 -i /tmp/orb/gl/f_%04d.png -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 34 -auto-alt-ref 0 aura-orb.webm

`post.py` adds the glow (Blender's compositor glare needs a GPU). Output is a 3 s seamless loop with transparency, about 1.1 MB.
