import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 120000,
    include: ['tests/**/*.test.ts'],
    env: {
      NODE_ENV: 'test',
      APP_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/speed_express_test',
      SESSION_SECRET: 'test-session-secret-must-be-long-enough-12345',
      OTP_PEPPER: 'test-otp-pepper-must-be-long-enough-12345678',
      OTP_EXPOSE_DEV_CODE: 'true',
      REDIS_ENABLED: 'false',
      EMAIL_PROVIDER: 'console',
      SMS_PROVIDER: 'console',
    },
  },
});
