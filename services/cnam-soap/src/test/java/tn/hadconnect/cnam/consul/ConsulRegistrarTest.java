package tn.hadconnect.cnam.consul;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

class ConsulRegistrarTest {

    @Test
    void registrationPayloadFollowsTheGlobalConvention() throws Exception {
        JsonNode p = new ObjectMapper().readTree(
                ConsulRegistrar.payload("cnam-soap", "cnam-soap-abc123", "172.28.0.42", 8080));
        assertThat(p.path("Name").asText()).isEqualTo("cnam-soap");
        assertThat(p.path("ID").asText()).isEqualTo("cnam-soap-abc123");
        assertThat(p.path("Address").asText()).isEqualTo("172.28.0.42");
        assertThat(p.path("Port").asInt()).isEqualTo(8080);
        assertThat(p.path("Tags").get(0).asText()).isEqualTo("protocol=soap");
        assertThat(p.path("Check").path("HTTP").asText()).isEqualTo("http://172.28.0.42:8080/health");
        assertThat(p.path("Check").path("Interval").asText()).isEqualTo("5s");
        assertThat(p.path("Check").path("DeregisterCriticalServiceAfter").asText()).isEqualTo("1m");
    }

    @Test
    void consulDownNeverBlocksStartup() {
        // nothing listens on port 1: onReady must return immediately (registration runs in a daemon thread)
        ConsulRegistrar r = new ConsulRegistrar(true, "http://127.0.0.1:1", "cnam-soap", 8080);
        long t0 = System.nanoTime();
        r.onReady();
        assertThat((System.nanoTime() - t0) / 1_000_000).isLessThan(500);
        r.deregister();
    }
}
