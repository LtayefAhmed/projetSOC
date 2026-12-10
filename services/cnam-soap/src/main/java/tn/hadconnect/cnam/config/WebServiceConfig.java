package tn.hadconnect.cnam.config;

import java.time.Clock;
import java.util.List;
import java.util.Properties;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ClassPathResource;
import org.springframework.oxm.jaxb.Jaxb2Marshaller;
import org.springframework.ws.config.annotation.WsConfigurerAdapter;
import org.springframework.ws.server.EndpointInterceptor;
import org.springframework.ws.soap.security.wss4j2.Wss4jSecurityInterceptor;
import org.springframework.ws.soap.server.endpoint.SoapFaultDefinition;
import org.springframework.ws.soap.server.endpoint.interceptor.PayloadValidatingInterceptor;
import org.springframework.ws.wsdl.wsdl11.ProviderBasedWsdl4jDefinition;
import org.springframework.ws.wsdl.wsdl11.provider.InliningXsdSchemaTypesProvider;
import org.springframework.ws.wsdl.wsdl11.provider.SoapProvider;
import org.springframework.ws.wsdl.wsdl11.provider.SuffixBasedMessagesProvider;
import org.springframework.xml.xsd.SimpleXsdSchema;
import org.springframework.xml.xsd.XsdSchema;
import tn.hadconnect.cnam.attestation.AttestationService;
import tn.hadconnect.cnam.domain.EquipementTarifRepository;
import tn.hadconnect.cnam.domain.LettreCleTarifRepository;
import tn.hadconnect.cnam.endpoint.CnamFaultException;
import tn.hadconnect.cnam.endpoint.CnamFaultExceptionResolver;
import tn.hadconnect.cnam.endpoint.RequestIdEndpointInterceptor;
import tn.hadconnect.cnam.rules.CoverageRules;
import tn.hadconnect.cnam.rules.InvalidRequestException;
import tn.hadconnect.cnam.rules.Tarifs;
import tn.hadconnect.cnam.ws.LettreCle;

/**
 * Spring-WS wiring. The MessageDispatcherServlet is Boot's ({@code spring.webservices.path=/ws},
 * transformWsdlLocations=true); the WSDL is generated from the contract XSD at {@code /ws/cnam.wsdl}.
 * No {@code @EnableWs} here on purpose: it would make Boot's WebServicesAutoConfiguration back off and the
 * servlet would never be mapped (Boot's auto-config already enables Spring-WS and picks up this WsConfigurer).
 */
@Configuration
public class WebServiceConfig extends WsConfigurerAdapter {

    public static final String NAMESPACE = "http://cnam.tn/had/v1";

    private final RequestIdEndpointInterceptor requestIdInterceptor;
    private final Wss4jSecurityInterceptor securityInterceptor;

    public WebServiceConfig(RequestIdEndpointInterceptor requestIdInterceptor,
                            Wss4jSecurityInterceptor securityInterceptor) {
        this.requestIdInterceptor = requestIdInterceptor;
        this.securityInterceptor = securityInterceptor;
    }

    @Bean
    public XsdSchema cnamSchema() {
        return new SimpleXsdSchema(new ClassPathResource("xsd/cnam-had.xsd"));
    }

    /**
     * Bean name "cnam" -> WSDL served at /ws/cnam.wsdl. Same providers as DefaultWsdl11Definition
     * (portType CnamHadPort, locationUri /ws, SOAP 1.1 binding CnamHadPortSoap11, service CnamHadPortService),
     * except the port-type provider, which attaches the typed faults instead of making them operations.
     */
    @Bean(name = "cnam")
    public ProviderBasedWsdl4jDefinition cnam(XsdSchema cnamSchema) {
        InliningXsdSchemaTypesProvider types = new InliningXsdSchemaTypesProvider();
        types.setSchema(cnamSchema);
        FaultAwarePortTypesProvider portTypes = new FaultAwarePortTypesProvider();
        portTypes.setPortTypeName("CnamHadPort");
        SoapProvider soap = new SoapProvider();
        soap.setLocationUri("/ws");
        soap.setServiceName("CnamHadPortService");

        ProviderBasedWsdl4jDefinition d = new ProviderBasedWsdl4jDefinition();
        d.setTargetNamespace(NAMESPACE);
        d.setTypesProvider(types);
        d.setMessagesProvider(new SuffixBasedMessagesProvider());
        d.setPortTypesProvider(portTypes);
        d.setBindingsProvider(soap);
        d.setServicesProvider(soap);
        return d;
    }

    @Override
    public void addInterceptors(List<EndpointInterceptor> interceptors) {
        // order matters: correlation id first (so security failures are logged with it), then auth, then XSD validation
        interceptors.add(requestIdInterceptor);
        interceptors.add(securityInterceptor);
        interceptors.add(payloadValidatingInterceptor());
    }

    private PayloadValidatingInterceptor payloadValidatingInterceptor() {
        PayloadValidatingInterceptor v = new PayloadValidatingInterceptor();
        v.setXsdSchema(cnamSchema());
        v.setValidateRequest(true);
        v.setValidateResponse(false);
        try {
            v.afterPropertiesSet();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        return v;
    }

    @Bean
    public Jaxb2Marshaller faultMarshaller() {
        Jaxb2Marshaller m = new Jaxb2Marshaller();
        m.setContextPath("tn.hadconnect.cnam.ws");
        return m;
    }

    @Bean
    public CnamFaultExceptionResolver cnamFaultExceptionResolver(Jaxb2Marshaller faultMarshaller) {
        CnamFaultExceptionResolver r = new CnamFaultExceptionResolver(faultMarshaller);
        Properties mappings = new Properties();
        mappings.setProperty(CnamFaultException.class.getName(), "CLIENT");
        mappings.setProperty(InvalidRequestException.class.getName(), "CLIENT");
        r.setExceptionMappings(mappings);
        SoapFaultDefinition def = new SoapFaultDefinition();
        def.setFaultCode(SoapFaultDefinition.SERVER);
        def.setFaultStringOrReason("Erreur interne CNAM");
        r.setDefaultFault(def);
        r.setOrder(1);
        return r;
    }

    @Bean
    public Clock clock() {
        return Clock.systemUTC();
    }

    @Bean
    public AttestationService attestationService(@Value("${cnam.emetteur:CNAM-HAD-SIM}") String emetteur) {
        return new AttestationService(emetteur);
    }

    /** Rules read the tariff tables on every decision (tiny tables; keeps seed reloads visible). */
    @Bean
    public CoverageRules coverageRules(LettreCleTarifRepository lettres, EquipementTarifRepository equipements, Clock clock) {
        return new CoverageRules(() -> {
            var l = Tarifs.lettresClesParDefaut();
            lettres.findAll().forEach(t -> l.put(LettreCle.fromValue(t.getLettreCle()), t.getValeur()));
            var e = new java.util.HashMap<String, java.math.BigDecimal>();
            equipements.findAll().forEach(t -> e.put(t.getCode(), t.getTarifJournalier()));
            return new Tarifs(l, e);
        }, clock);
    }
}
