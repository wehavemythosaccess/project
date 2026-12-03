FROM kicad/kicad:10.0.8-full

# Node and gltf-transform for ?slim=1 (meshopt-compressed GLB for the web).
USER root
RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN npm install --omit=dev --no-audit --no-fund \
      @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer@0.22 \
 && npm cache clean --force
COPY export_server.py slim_glb.mjs /app/
USER kicad

ENV KICAD_3DMODELS=/usr/share/kicad/3dmodels PORT=8000 HOME=/tmp
EXPOSE 8000
ENTRYPOINT []
CMD ["python3", "-u", "/app/export_server.py"]
