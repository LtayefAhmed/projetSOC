package tn.hadconnect.cnam.endpoint;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.ws.test.server.RequestCreators.withSoapEnvelope;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import javax.xml.namespace.NamespaceContext;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.transform.TransformerFactory;
import javax.xml.transform.dom.DOMResult;
import javax.xml.transform.stream.StreamSource;
import javax.xml.xpath.XPath;
import javax.xml.xpath.XPathConstants;
import javax.xml.xpath.XPathFactory;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.ws.WebServiceMessage;
import org.springframework.ws.test.server.MockWebServiceClient;
import org.springframework.ws.wsdl.wsdl11.Wsdl11Definition;
import org.w3c.dom.Document;
import org.w3c.dom.NodeList;
import tn.hadconnect.cnam.domain.AccordRepository;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CnamEndpointIT {

    private static final String NS = "http://cnam.tn/had/v1";
    private static final String P01 = "10234567-11"; // VALID, APCI-08
    private static final String P11 = "10234577-21"; // EXPIRED, APCI-08
    private static final String P12 = "10234578-32"; // NO_APCI

    @Autowired ApplicationContext ctx;
    @Autowired MockMvc mvc;
    @Autowired AccordRepository accords;
    @Autowired @Qualifier("cnam") Wsdl11Definition wsdl;

    private MockWebServiceClient client;

    @BeforeEach
    void setUp() {
        client = MockWebServiceClient.createClient(ctx);
    }

    // ---------------------------------------------------------------- helpers

    private static String security(String password) {
        return """
            <wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd" soapenv:mustUnderstand="1">
              <wsse:UsernameToken>
                <wsse:Username>orchestrator</wsse:Username>
                <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">%s</wsse:Password>
              </wsse:UsernameToken>
            </wsse:Security>""".formatted(password);
    }

    private static String envelope(String header, String body) {
        return """
            <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:c="http://cnam.tn/had/v1">
              <soapenv:Header>%s</soapenv:Header>
              <soapenv:Body>%s</soapenv:Body>
            </soapenv:Envelope>""".formatted(header, body);
    }

    private Document call(String body) throws Exception {
        return send(envelope(security("cnam-dev-secret") + "<c:RequestId>req-it-1</c:RequestId>", body));
    }

    private Document send(String env) throws Exception {
        AtomicReference<WebServiceMessage> res = new AtomicReference<>();
        client.sendRequest(withSoapEnvelope(new StreamSource(new StringReader(env))))
                .andExpect((request, response) -> res.set(response));
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        res.get().writeTo(out);
        DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
        f.setNamespaceAware(true);
        return f.newDocumentBuilder().parse(new ByteArrayInputStream(out.toByteArray()));
    }

    private static final XPath XP = XPathFactory.newInstance().newXPath();
    static {
        Map<String, String> ns = Map.of("c", NS, "soapenv", "http://schemas.xmlsoap.org/soap/envelope/",
                "wsdl", "http://schemas.xmlsoap.org/wsdl/");
        XP.setNamespaceContext(new NamespaceContext() {
            public String getNamespaceURI(String p) { return ns.get(p); }
            public String getPrefix(String uri) { return null; }
            public Iterator<String> getPrefixes(String uri) { return null; }
        });
    }

    private static String x(Document d, String expr) throws Exception {
        return (String) XP.evaluate(expr, d, XPathConstants.STRING);
    }

    private static String demande(String matricule, String type, String codeApci, String ref) {
        return """
            <c:demanderAccordPrealableRequest>
              <c:matriculeAssure>%s</c:matriculeAssure>
              <c:typePrestation>%s</c:typePrestation>
              %s
              <c:dureeJours>30</c:dureeJours>
              <c:actes><c:lettreCle>V</c:lettreCle><c:coefficient>1</c:coefficient><c:quantite>10</c:quantite></c:actes>
              <c:actes><c:lettreCle>AMI</c:lettreCle><c:coefficient>2</c:coefficient><c:quantite>30</c:quantite></c:actes>
              <c:equipements><c:code>OXY_CONC</c:code><c:libelle>Oxygen concentrator</c:libelle><c:joursLocation>30</c:joursLocation></c:equipements>
              %s
            </c:demanderAccordPrealableRequest>""".formatted(matricule, type,
                codeApci == null ? "" : "<c:codeAPCI>" + codeApci + "</c:codeAPCI>",
                ref == null ? "" : "<c:referenceDemande>" + ref + "</c:referenceDemande>");
    }

    // ------------------------------------------------------------------ tests

    @Test
    void wsdlExposesExactlyTheFiveOperations() throws Exception {
        DOMResult r = new DOMResult();
        TransformerFactory.newInstance().newTransformer().transform(wsdl.getSource(), r);
        Document d = (Document) r.getNode();
        NodeList ops = (NodeList) XP.evaluate("//wsdl:portType[@name='CnamHadPort']/wsdl:operation/@name", d,
                XPathConstants.NODESET);
        List<String> names = new ArrayList<>();
        for (int i = 0; i < ops.getLength(); i++) names.add(ops.item(i).getNodeValue());
        assertThat(names).containsExactlyInAnyOrder("verifierEligibiliteAPCI", "demanderAccordPrealable",
                "consulterAccordPrealable", "annulerAccordPrealable", "simulerPriseEnCharge");
        assertThat(x(d, "//*[local-name()='address']/@location")).endsWith("/ws");
    }

    @Test
    void healthIsUpWithoutAuthentication() throws Exception {
        mvc.perform(get("/health")).andExpect(status().isOk()).andExpect(content().json("{\"status\":\"UP\"}"));
    }

    @Test
    void unknownInsuredGivesAssureInconnuFault() throws Exception {
        Document d = call(demande("99999999-99", "HAD", null, null));
        assertThat(x(d, "//soapenv:Fault/faultcode")).endsWith("Client");
        assertThat(x(d, "//soapenv:Fault/detail/c:AssureInconnuFault/c:matriculeAssure")).isEqualTo("99999999-99");
    }

    @Test
    void apciHadIsAccordedWithAttestationAndEchoesRequestId() throws Exception {
        Document d = call(demande(P01, "HAD", "APCI-08", null));
        assertThat(x(d, "//c:accord/c:statut")).isEqualTo("ACCORDE");
        assertThat(x(d, "//c:accord/c:tauxApplique")).isEqualTo("100");
        assertThat(x(d, "//c:accord/c:montantPrisEnCharge")).isEqualTo("1780.000");
        assertThat(x(d, "//c:accord/c:numeroAccord")).startsWith("AP-");
        assertThat(x(d, "//c:accord/c:attestation/c:hash")).matches("[0-9a-f]{64}");
        assertThat(x(d, "//c:accord/c:attestation/c:emetteur")).isNotBlank();
        assertThat(x(d, "//soapenv:Header/c:RequestId")).isEqualTo("req-it-1");
    }

    @Test
    void sameReferenceDemandeReturnsTheSameAccord() throws Exception {
        String first = x(call(demande(P01, "HAD", "APCI-08", "wf-123:cnam")), "//c:accord/c:numeroAccord");
        long count = accords.count();
        String second = x(call(demande(P01, "HAD", "APCI-08", "wf-123:cnam")), "//c:accord/c:numeroAccord");
        assertThat(second).isEqualTo(first);
        assertThat(accords.count()).isEqualTo(count);
    }

    @Test
    void expiredRightsRefuseHadButNeverEmergencyTransport() throws Exception {
        Document had = call(demande(P11, "HAD", "APCI-08", null));
        assertThat(x(had, "//c:accord/c:statut")).isEqualTo("REFUSE");
        assertThat(x(had, "//c:accord/c:motifRefus")).isEqualTo("DROITS_EXPIRES");

        Document samu = call(demande(P11, "TRANSPORT_URGENCE", null, null));
        assertThat(x(samu, "//c:accord/c:statut")).isEqualTo("ACCORDE");
    }

    @Test
    void cancelSetsAnnuleAndSecondCancelIsIdempotent() throws Exception {
        String numero = x(call(demande(P01, "HAD", "APCI-08", null)), "//c:accord/c:numeroAccord");
        String cancel = """
            <c:annulerAccordPrealableRequest><c:numeroAccord>%s</c:numeroAccord><c:motif>saga compensation</c:motif></c:annulerAccordPrealableRequest>"""
                .formatted(numero);

        Document first = call(cancel);
        assertThat(x(first, "//c:accord/c:statut")).isEqualTo("ANNULE");
        assertThat(x(first, "//c:accord/c:numeroAccord")).isEqualTo(numero);

        Document second = call(cancel);
        assertThat(x(second, "//soapenv:Fault")).isEmpty();
        assertThat(x(second, "//c:accord/c:statut")).isEqualTo("ANNULE");
        assertThat(x(second, "//c:accord/c:attestation/c:hash")).isEqualTo(x(first, "//c:accord/c:attestation/c:hash"));

        Document consult = call("<c:consulterAccordPrealableRequest><c:numeroAccord>%s</c:numeroAccord></c:consulterAccordPrealableRequest>"
                .formatted(numero));
        assertThat(x(consult, "//c:accord/c:statut")).isEqualTo("ANNULE");
    }

    @Test
    void unknownAccordGivesAccordIntrouvableFault() throws Exception {
        Document c = call("<c:consulterAccordPrealableRequest><c:numeroAccord>AP-NOPE</c:numeroAccord></c:consulterAccordPrealableRequest>");
        assertThat(x(c, "//soapenv:Fault/detail/c:AccordIntrouvableFault/c:numeroAccord")).isEqualTo("AP-NOPE");
        Document a = call("<c:annulerAccordPrealableRequest><c:numeroAccord>AP-NOPE</c:numeroAccord><c:motif>x</c:motif></c:annulerAccordPrealableRequest>");
        assertThat(x(a, "//soapenv:Fault/detail/c:AccordIntrouvableFault/c:numeroAccord")).isEqualTo("AP-NOPE");
    }

    @Test
    void eligibilityReflectsApciEnrolmentAndRights() throws Exception {
        Document p01 = call("<c:verifierEligibiliteAPCIRequest><c:matriculeAssure>%s</c:matriculeAssure><c:codeAPCI>APCI-08</c:codeAPCI></c:verifierEligibiliteAPCIRequest>".formatted(P01));
        assertThat(x(p01, "//c:eligible")).isEqualTo("true");
        assertThat(x(p01, "//c:droitsValides")).isEqualTo("true");
        assertThat(x(p01, "//c:tauxPriseEnCharge")).isEqualTo("100");
        assertThat(x(p01, "//c:affectionsAPCI")).isEqualTo("APCI-08");

        Document p12 = call("<c:verifierEligibiliteAPCIRequest><c:matriculeAssure>%s</c:matriculeAssure></c:verifierEligibiliteAPCIRequest>".formatted(P12));
        assertThat(x(p12, "//c:eligible")).isEqualTo("false");
        assertThat(x(p12, "//c:droitsValides")).isEqualTo("true");

        Document p11 = call("<c:verifierEligibiliteAPCIRequest><c:matriculeAssure>%s</c:matriculeAssure><c:codeAPCI>APCI-08</c:codeAPCI></c:verifierEligibiliteAPCIRequest>".formatted(P11));
        assertThat(x(p11, "//c:eligible")).isEqualTo("false");
        assertThat(x(p11, "//c:droitsValides")).isEqualTo("false");
    }

    @Test
    void simulationQuotesWithoutPersisting() throws Exception {
        long before = accords.count();
        Document d = call("""
            <c:simulerPriseEnChargeRequest>
              <c:matriculeAssure>%s</c:matriculeAssure>
              <c:typePrestation>EQUIPEMENT</c:typePrestation>
              <c:dureeJours>30</c:dureeJours>
              <c:equipements><c:code>PULSE_OX</c:code><c:joursLocation>30</c:joursLocation></c:equipements>
            </c:simulerPriseEnChargeRequest>""".formatted(P12));
        assertThat(x(d, "//c:statut")).isEqualTo("ACCORDE");
        assertThat(x(d, "//c:tauxApplique")).isEqualTo("50");
        assertThat(x(d, "//c:montantPrisEnCharge")).isEqualTo("45.000");
        assertThat(x(d, "//c:montantTotal")).isEqualTo("90.000");
        assertThat(accords.count()).isEqualTo(before);
    }

    @Test
    void requestWithoutUsernameTokenIsRejected() throws Exception {
        long before = accords.count();
        Document d = send(envelope("", demande(P01, "HAD", "APCI-08", null)));
        assertThat(x(d, "//soapenv:Fault/faultcode")).isNotBlank();
        assertThat(x(d, "//c:accord")).isEmpty();
        assertThat(accords.count()).isEqualTo(before);
    }

    @Test
    void requestWithWrongPasswordIsRejected() throws Exception {
        Document d = send(envelope(security("wrong"), demande(P01, "HAD", "APCI-08", null)));
        assertThat(x(d, "//soapenv:Fault/faultcode")).isNotBlank();
        assertThat(x(d, "//c:accord")).isEmpty();
    }

    @Test
    void schemaInvalidRequestIsAClientFault() throws Exception {
        Document d = call(demande("not-a-matricule", "HAD", null, null));
        assertThat(x(d, "//soapenv:Fault/faultcode")).endsWith("Client");
    }
}
