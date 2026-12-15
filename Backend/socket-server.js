/**
 * Standalone Socket.IO server.
 *
 * Runs on SOCKET_PORT (default 5001). The API and workers emit to it through the Redis
 * emitter, so this only works with REDIS_ENABLED=true. Enable on the API side with
 * SOCKET_STANDALONE=true, and point the frontend VITE_SOCKET_URL at this port.
 */
import http from 'http';
import { config } from './src/config/env.js';
import { validateConfig } from './src/config/validateEnv.js';
import { connectDB, disconnectDB } from './src/config/db.js';
import { connectRedis, closeRedis } from './src/config/redis.js';
import { initSocket } from './src/config/socket.js';
import { initializeQueues, closeBullMQConnection } from './src/queues/index.js';
import { initializeFirebaseRealtime } from './src/config/firebase.js';
import { logger } from './src/utils/logger.js';

const SHUTDOWN_TIMEOUT_MS = 10000;
let server = null;

const gracefulShutdown = async (signal) => {
    logger.info(`[socket-server] ${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS);
    force.unref();
    try {
        if (server) await new Promise((resolve) => server.close(resolve));
        await disconnectDB();
        await closeRedis();
        await closeBullMQConnection();
        process.exit(0);
    } catch (err) {
        logger.error(`[socket-server] Shutdown error: ${err.message}`);
        process.exit(1);
    }
};

const start = async () => {
    try {
        validateConfig();

        if (!config.redisEnabled) {
            logger.error('[socket-server] REDIS_ENABLED must be true so the API can reach this process. Exiting.');
            process.exit(1);
        }
        if (config.socketPort === Number(config.port)) {
            logger.error(`[socket-server] SOCKET_PORT (${config.socketPort}) must differ from PORT. Exiting.`);
            process.exit(1);
        }

        initializeFirebaseRealtime();
        await connectDB();
        // Redis client is used for the hot location buffer in the update-location handler.
        await connectRedis();
        if (config.bullmqEnabled) {
            try {
                initializeQueues();
            } catch (err) {
                logger.error(`[socket-server] BullMQ init error (continuing): ${err.message}`);
            }
        }

        const httpServer = http.createServer((req, res) => {
            if (req.url === '/health') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await initSocket(httpServer);

        server = httpServer.listen(config.socketPort, config.socketHost, () => {
            logger.info(`[socket-server] Running in ${config.nodeEnv} mode on ${config.socketHost}:${config.socketPort}`);
        });

        server.on('error', (err) => {
            logger.error(
                err.code === 'EADDRINUSE'
                    ? `[socket-server] Port ${config.socketPort} is already in use.`
                    : `[socket-server] Server error: ${err.message}`
            );
            process.exit(1);
        });

        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
        process.on('unhandledRejection', (err) => {
            logger.error(`[socket-server] Unhandled Rejection: ${err?.message || err}`);
        });
        process.on('uncaughtException', (err) => {
            logger.error(`[socket-server] Uncaught Exception: ${err?.message || err}`);
            if (config.nodeEnv === 'production') process.exit(1);
        });
    } catch (err) {
        logger.error(`[socket-server] Failed to start: ${err.message}`);
        process.exit(1);
    }
};

start();
