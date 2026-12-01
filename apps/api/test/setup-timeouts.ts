// The database suites build a whole app, a schema's worth of rows and real
// images in their setup. On a busy machine that can take longer than Jest's
// five seconds, so they are given thirty. Unit tests keep the default.
if (process.env.TEST_DATABASE_URL) jest.setTimeout(30_000);
