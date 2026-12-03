# kicad-cli export service for the studio. KiCad's -full image ships the stock 3D models.
FROM kicad/kicad:10.0.8-full
COPY export_server.py /app/export_server.py
ENV KICAD_3DMODELS=/usr/share/kicad/3dmodels PORT=8000 HOME=/tmp
EXPOSE 8000
ENTRYPOINT []
CMD ["python3", "-u", "/app/export_server.py"]
