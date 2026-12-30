.PHONY: help install lint lint-code format format-check test check docker-lint fe-dev fe-build fe-lint fe-typecheck fe-format-check be-server be-lint be-format-check be-test be-docker-up be-docker-down be-docker-logs fetch-user aws-e2e clean

# Default target
help:
	@echo "Letterboxd Analysis - Developer Commands"
	@echo ""
	@echo "Commands:"
	@echo "  make install         Install all dependencies"
	@echo "  make lint            Lint all code (frontend + backend + docker)"
	@echo "  make lint-code       Lint frontend + backend code only (fast, no Docker)"
	@echo "  make format          Format all code"
	@echo "  make format-check    Check formatting without modifying files"
	@echo "  make test            Run all tests"
	@echo "  make check           Fast local check (typecheck + lint-code + format-check + unit tests)"
	@echo "  make clean           Remove build artifacts & docker volumes"
	@echo ""
	@echo "Frontend:"
	@echo "  make fe-dev          Start frontend dev server"
	@echo "  make fe-build        Build frontend for production"
	@echo "  make fe-typecheck    Typecheck frontend (tsc --noEmit)"
	@echo ""
	@echo "Backend:"
	@echo "  make be-server       Start local Express server (port 4000)"
	@echo "  make be-test         Run backend unit tests"
	@echo "  make be-docker-up    Start backend Docker containers"
	@echo "  make be-docker-down  Stop backend Docker containers"
	@echo "  make be-docker-logs  View Docker container logs"
	@echo "  make fetch-user      Fetch user films & ratings (USER=bcaglaraydin)"
	@echo ""
	@echo "AWS E2E: (Requires API_GATEWAY_URL & TEST_USERNAME env vars)"
	@echo "  make aws-e2e         Run E2E test against AWS"

# Setup
install:
	cd frontend && npm install
	cd backend && npm install

# Frontend
fe-dev:
	cd frontend && npm run dev

fe-build:
	cd frontend && npm run build

fe-lint:
	cd frontend && npm run lint

fe-typecheck:
	cd frontend && npm run typecheck

fe-format-check:
	cd frontend && npm run format:check

# Backend
be-server:
	cd backend && npm run server

be-lint:
	cd backend && npm run lint

be-format-check:
	cd backend && npm run format:check

be-test:
	cd backend && npm test

be-docker-up:
	cd backend && docker compose up --build -d

be-docker-down:
	cd backend && docker compose down

be-docker-logs:
	cd backend && docker compose logs -f

USER = bcaglaraydin

fetch-user:
	cd backend && node scripts/fetch_user_data.js $(USER)

# Quality
docker-lint:
	@echo "Linting Dockerfiles with hadolint..."
	docker run --rm -i hadolint/hadolint hadolint --ignore DL3041 - < backend/docker/base/Dockerfile
	docker run --rm -i hadolint/hadolint hadolint --ignore DL3041 - < backend/docker/lambdas/worker/Dockerfile
	docker run --rm -i hadolint/hadolint hadolint --ignore DL3041 - < backend/docker/lambdas/status/Dockerfile
	docker run --rm -i hadolint/hadolint hadolint --ignore DL3041 - < backend/docker/lambdas/start/Dockerfile
	docker run --rm -i hadolint/hadolint hadolint --ignore DL3041 - < backend/docker/lambdas/list-scraper/Dockerfile

lint-code: fe-lint be-lint

lint: fe-lint be-lint docker-lint

format:
	cd frontend && npm run format
	cd backend && npm run format

format-check: fe-format-check be-format-check

test: be-test

check: fe-typecheck lint-code format-check be-test

# AWS E2E
aws-e2e:
	cd backend && npm run test:e2e

# Cleanup
clean:
	-cd backend && docker compose down -v --rmi local
