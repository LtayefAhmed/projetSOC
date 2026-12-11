import { describe, it, expect } from 'vitest';
import { GrpcTelemetryClient } from '../src/telemetry.js';

describe('GrpcTelemetryClient', () => {
  it('follows the address Consul reports instead of the one resolved at startup', async () => {
    const answers = ['10.0.0.5:50051', '10.0.0.9:50051'];
    const client = new GrpcTelemetryClient(async () => answers.shift() ?? '10.0.0.9:50051');
    await client.refresh();
    expect(client.target).toBe('10.0.0.5:50051');
    await client.refresh();
    expect(client.target).toBe('10.0.0.9:50051');
    client.close();
  });
});
