package tn.hadconnect.cnam.endpoint;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.oxm.Marshaller;
import org.springframework.ws.soap.SoapFault;
import org.springframework.ws.soap.server.endpoint.SoapFaultMappingExceptionResolver;

/** Maps exceptions to SOAP faults and adds the typed XSD detail element for {@link CnamFaultException}. */
public class CnamFaultExceptionResolver extends SoapFaultMappingExceptionResolver {

    private static final Logger log = LoggerFactory.getLogger(CnamFaultExceptionResolver.class);

    private final Marshaller marshaller;

    public CnamFaultExceptionResolver(Marshaller marshaller) {
        this.marshaller = marshaller;
    }

    @Override
    protected void customizeFault(Object endpoint, Exception ex, SoapFault fault) {
        if (ex instanceof CnamFaultException cfe && cfe.getDetail() != null) {
            try {
                marshaller.marshal(cfe.getDetail(), fault.addFaultDetail().getResult());
            } catch (Exception e) {
                log.error("could not marshal fault detail", e);
            }
            log.info("soap fault: {}", ex.getMessage());
        } else {
            log.warn("soap fault: {}", ex.toString(), ex);
        }
    }
}
