FROM node:22-alpine
WORKDIR /app
COPY . /app
EXPOSE 8080
HEALTHCHECK --interval=1s --timeout=2s --retries=4 --start-period=2s CMD ["node","-e","fetch('http://127.0.0.1:8080/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "/app/server.mjs"]
