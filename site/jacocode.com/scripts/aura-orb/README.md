# Aura orb (JACO Remote)

The intelligence sphere on the Core and Call screens. It is not a globe: a dark glass sphere with a neural network inside it (neurons, synapses and a pulsing core), a glowing lattice on the shell, flat chrome orbit ribbons tilted across it, comet streaks and beads that race around the orbits, sparks, and a dark chrome platform with light rings and a beam. It is rendered, not run live, so it looks the same on every phone.

Rebuild (Blender as a Python module, `pip install bpy`, CPU only):

    python3 build.py 640 1 120 24 /tmp/orb/fr/     # 120 frames, 640 px, 24 samples, motion blur
    for f in /tmp/orb/fr/*.png; do python3 post.py "$f" "/tmp/orb/gl/$(basename "$f")" /tmp/orb/dark.png; done
    ffmpeg -framerate 30 -i /tmp/orb/gl/%04d.png -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 36 -auto-alt-ref 0 aura-orb.webm

`post.py` adds the bloom (Blender's compositor glare needs a GPU). Output is a 4 s seamless loop with transparency.

Colour note: the render uses the Standard view transform, so dark emission values are lifted by the sRGB curve. Keep backdrop emission in the 0.001 to 0.005 range or the glass turns light blue.
