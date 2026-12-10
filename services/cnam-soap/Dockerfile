# syntax=docker/dockerfile:1
# Build context = repo root:  docker build -f services/cnam-soap/Dockerfile [--target test] .
# The repo layout is reproduced under /src so the pom reads the contract from ../../contracts.

FROM maven:3.9-eclipse-temurin-21 AS deps
WORKDIR /src/services/cnam-soap
COPY services/cnam-soap/mvnw services/cnam-soap/pom.xml ./
COPY services/cnam-soap/.mvn .mvn
COPY contracts/soap /src/contracts/soap
RUN --mount=type=cache,target=/root/.m2 sh ./mvnw -B -q dependency:go-offline || true

FROM deps AS test
COPY contracts/seed /src/contracts/seed
COPY services/cnam-soap/src src
RUN --mount=type=cache,target=/root/.m2 sh ./mvnw -B test

FROM test AS build
RUN --mount=type=cache,target=/root/.m2 sh ./mvnw -B -q -DskipTests package

FROM eclipse-temurin:21-jre-alpine AS runtime
RUN addgroup -S app && adduser -S -G app -u 10001 app
WORKDIR /app
COPY --from=build /src/services/cnam-soap/target/cnam-soap.jar /app/app.jar
COPY contracts/seed/seed.json /contracts/seed/seed.json
ENV JAVA_OPTS="-Xmx384m" \
    SEED_FILE=/contracts/seed/seed.json
USER app
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=40s --retries=10 \
  CMD wget -qO- http://127.0.0.1:8080/health | grep -q UP || exit 1
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar"]
