FROM node:24-bookworm-slim
WORKDIR /app
COPY *.js package.json vercel.json ./
COPY api ./api
COPY public ./public
RUN mkdir /data && chown node:node /data
WORKDIR /data
USER node
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "/app/server.js"]
