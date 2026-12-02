import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    // Los tests usan la base en memoria: no tocan Atlas.
    env: {
      NODE_ENV: 'test',
      MONGODB_URI: 'memory',
      FRONT_URL: 'http://localhost:5173',
      API_URL: 'http://localhost:4000',
      LOG_LEVEL: 'silent',
    },
    fileParallelism: false,
  },
})
