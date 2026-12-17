FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation poppler-utils nodejs npm && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir psycopg2-binary
WORKDIR /app
COPY . /app
# the catalogue's renderer: node + playwright-core, driving the system Chromium (no browser download)
RUN npm install --omit=dev playwright-core 2>/dev/null || npm install playwright-core
RUN rm -rf /app/data /app/deploy
ENV HOSTED=1 BIND_HOST=0.0.0.0 YAX_CHROME=/usr/bin/chromium
VOLUME /app/data
EXPOSE 8000
CMD ["python3", "server.py"]
