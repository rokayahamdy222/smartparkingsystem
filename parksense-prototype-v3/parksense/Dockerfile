# NOT TESTED in the authoring environment (no Docker available there). Runs the whole prototype in one container.
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV NODE_NO_WARNINGS=1
EXPOSE 3080
CMD ["node", "start.js"]
