package tn.hadconnect.cnam.endpoint;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

/** Over real HTTP: the MessageDispatcherServlet is mapped at /ws, WSDL GET needs no WS-Security. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class CnamHttpIT {

    @LocalServerPort int port;
    private final HttpClient http = HttpClient.newHttpClient();

    private HttpResponse<String> get(String path) throws Exception {
        return http.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).GET().build(),
                HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void wsdlIsServedWithoutAuthAndListsFiveOperations() throws Exception {
        HttpResponse<String> res = get("/ws/cnam.wsdl");
        assertThat(res.statusCode()).isEqualTo(200);
        Matcher m = Pattern.compile("<wsdl:operation name=\"(\\w+)\">").matcher(res.body());
        java.util.Set<String> ops = new java.util.TreeSet<>();
        while (m.find()) ops.add(m.group(1));
        assertThat(ops).containsExactly("annulerAccordPrealable", "consulterAccordPrealable",
                "demanderAccordPrealable", "simulerPriseEnCharge", "verifierEligibiliteAPCI");
        // transformWsdlLocations: the address reflects the host the WSDL was fetched from
        assertThat(res.body()).contains("location=\"http://localhost:" + port + "/ws\"");
    }

    @Test
    void soapCallOverHttpWithUsernameToken() throws Exception {
        String env = """
            <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:c="http://cnam.tn/had/v1">
              <soapenv:Header>
                <wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
                  <wsse:UsernameToken>
                    <wsse:Username>orchestrator</wsse:Username>
                    <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">cnam-dev-secret</wsse:Password>
                  </wsse:UsernameToken>
                </wsse:Security>
              </soapenv:Header>
              <soapenv:Body>
                <c:verifierEligibiliteAPCIRequest><c:matriculeAssure>10234567-11</c:matriculeAssure></c:verifierEligibiliteAPCIRequest>
              </soapenv:Body>
            </soapenv:Envelope>""";
        HttpResponse<String> res = http.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/ws"))
                        .header("Content-Type", "text/xml; charset=utf-8").header("SOAPAction", "\"\"")
                        .header("X-Request-ID", "http-rid-1")
                        .POST(HttpRequest.BodyPublishers.ofString(env)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(res.statusCode()).isEqualTo(200);
        assertThat(res.body()).containsPattern("<(\\w+:)?eligible>true</(\\w+:)?eligible>")
                .doesNotContain("Fault");
        // no SOAP RequestId header sent: the HTTP X-Request-ID is used and echoed in the SOAP header
        assertThat(res.body()).contains("http-rid-1");
    }

    @Test
    void healthIsUp() throws Exception {
        HttpResponse<String> res = get("/health");
        assertThat(res.statusCode()).isEqualTo(200);
        assertThat(res.body()).isEqualTo("{\"status\":\"UP\"}");
    }
}
