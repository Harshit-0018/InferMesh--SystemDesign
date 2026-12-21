FROM node:24-slim
WORKDIR /app
COPY snapshot.js routing.js semantic.js state.js server.js index.html package.json ./
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 DB=/data/mesh.db
EXPOSE 8080
CMD ["node","server.js"]
