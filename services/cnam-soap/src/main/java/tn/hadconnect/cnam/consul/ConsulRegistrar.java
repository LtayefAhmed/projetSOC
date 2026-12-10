package tn.hadconnect.cnam.consul;

import jakarta.annotation.PreDestroy;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Collections;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Self-registration in Consul, in a background daemon thread: retries every 5 s until Consul accepts,
 * then re-checks every 30 s and re-registers if Consul lost it (dev agent restart). Never blocks or
 * fails startup. Deregisters best-effort on shutdown.
 */
@Component
public class ConsulRegistrar {

    private static final Logger log = LoggerFactory.getLogger(ConsulRegistrar.class);

    private final boolean enabled;
    private final String consul;
    private final String name;
    private final int port;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    private volatile boolean running = true;
    private volatile String serviceId;

    public ConsulRegistrar(@Value("${cnam.consul.enabled:true}") boolean enabled,
                           @Value("${cnam.consul.addr:http://consul:8500}") String consul,
                           @Value("${spring.application.name:cnam-soap}") String name,
                           @Value("${server.port:8080}") int port) {
        this.enabled = enabled;
        this.consul = consul.endsWith("/") ? consul.substring(0, consul.length() - 1) : consul;
        this.name = name;
        this.port = port;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onReady() {
        if (!enabled) {
            log.info("consul registration disabled");
            return;
        }
        Thread t = new Thread(this::loop, "consul-registrar");
        t.setDaemon(true);
        t.start();
    }

    static String hostname() {
        String h = System.getenv("HOSTNAME");
        if (h != null && !h.isBlank()) {
            return h;
        }
        try {
            return InetAddress.getLocalHost().getHostName();
        } catch (Exception e) {
            return "localhost";
        }
    }

    /**
     * First non-loopback IPv4 of the container. Registering the IP (not the hostname) lets Consul DNS answer
     * A/SRV directly instead of a CNAME into Docker DNS, which Kong needs. Falls back to the hostname.
     */
    static String containerAddress() {
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) {
                    continue;
                }
                for (InetAddress a : Collections.list(nif.getInetAddresses())) {
                    if (a instanceof Inet4Address && !a.isLoopbackAddress()) {
                        return a.getHostAddress();
                    }
                }
            }
        } catch (Exception e) {
            log.debug("could not list network interfaces: {}", e.toString());
        }
        return hostname();
    }

    static String payload(String name, String id, String host, int port) {
        return """
            {"Name":"%s","ID":"%s","Address":"%s","Port":%d,"Tags":["protocol=soap"],\
            "Check":{"HTTP":"http://%s:%d/health","Interval":"5s","Timeout":"3s","DeregisterCriticalServiceAfter":"1m"}}"""
                .formatted(name, id, host, port, host, port);
    }

    private void loop() {
        String host = containerAddress();
        serviceId = name + "-" + hostname();
        boolean registered = false;
        while (running) {
            try {
                if (!registered || !stillRegistered()) {
                    register(host);
                    if (!registered) {
                        log.info("registered in consul as {} ({}:{})", serviceId, host, port);
                    }
                    registered = true;
                }
            } catch (Exception e) {
                if (registered) {
                    log.warn("consul unreachable ({}), will retry", e.toString());
                } else {
                    log.warn("consul registration failed ({}), retrying in 5 s", e.toString());
                }
                registered = false;
            }
            sleep(registered ? 30_000 : 5_000);
        }
    }

    private void register(String host) throws Exception {
        HttpRequest req = HttpRequest.newBuilder(URI.create(consul + "/v1/agent/service/register"))
                .timeout(Duration.ofSeconds(3))
                .header("Content-Type", "application/json")
                .PUT(HttpRequest.BodyPublishers.ofString(payload(name, serviceId, host, port)))
                .build();
        HttpResponse<String> res = http.send(req, HttpResponse.BodyHandlers.ofString());
        if (res.statusCode() / 100 != 2) {
            throw new IllegalStateException("consul HTTP " + res.statusCode() + ": " + res.body());
        }
    }

    private boolean stillRegistered() throws Exception {
        HttpRequest req = HttpRequest.newBuilder(URI.create(consul + "/v1/agent/service/" + serviceId))
                .timeout(Duration.ofSeconds(3)).GET().build();
        return http.send(req, HttpResponse.BodyHandlers.discarding()).statusCode() == 200;
    }

    private void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            running = false;
        }
    }

    @PreDestroy
    public void deregister() {
        running = false;
        if (!enabled || serviceId == null) {
            return;
        }
        try {
            HttpRequest req = HttpRequest.newBuilder(URI.create(consul + "/v1/agent/service/deregister/" + serviceId))
                    .timeout(Duration.ofSeconds(2)).PUT(HttpRequest.BodyPublishers.noBody()).build();
            http.send(req, HttpResponse.BodyHandlers.discarding());
        } catch (Exception e) {
            log.debug("consul deregistration skipped: {}", e.toString());
        }
    }
}
