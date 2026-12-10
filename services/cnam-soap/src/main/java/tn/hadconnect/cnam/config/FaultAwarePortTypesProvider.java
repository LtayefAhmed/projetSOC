package tn.hadconnect.cnam.config;

import java.util.List;
import java.util.Map;
import javax.wsdl.Definition;
import javax.wsdl.Fault;
import javax.wsdl.Message;
import javax.wsdl.Operation;
import javax.wsdl.PortType;
import javax.wsdl.WSDLException;
import javax.xml.namespace.QName;
import org.springframework.ws.wsdl.wsdl11.provider.SuffixBasedPortTypesProvider;

/**
 * Spring-WS's suffix provider would turn each {@code *Fault} element into an operation of its own
 * (AssureInconnu, AccordIntrouvable...). This provider keeps the five real operations and attaches the
 * typed fault messages to the operations that can raise them, so WSDL clients (zeep) know the fault types.
 */
class FaultAwarePortTypesProvider extends SuffixBasedPortTypesProvider {

    private static final Map<String, List<String>> FAULTS = Map.of(
            "verifierEligibiliteAPCI", List.of("AssureInconnuFault"),
            "demanderAccordPrealable", List.of("AssureInconnuFault"),
            "simulerPriseEnCharge", List.of("AssureInconnuFault"),
            "consulterAccordPrealable", List.of("AccordIntrouvableFault"),
            "annulerAccordPrealable", List.of("AccordIntrouvableFault"));

    @Override
    protected String getOperationName(Message message) {
        return isFaultMessage(message) ? null : super.getOperationName(message);
    }

    @Override
    public void addPortTypes(Definition definition) throws WSDLException {
        super.addPortTypes(definition);
        String ns = definition.getTargetNamespace();
        for (Object pt : definition.getPortTypes().values()) {
            for (Object o : ((PortType) pt).getOperations()) {
                Operation op = (Operation) o;
                for (String faultName : FAULTS.getOrDefault(op.getName(), List.of())) {
                    Message msg = definition.getMessage(new QName(ns, faultName));
                    if (msg != null && op.getFault(faultName) == null) {
                        Fault fault = definition.createFault();
                        fault.setName(faultName);
                        fault.setMessage(msg);
                        op.addFault(fault);
                    }
                }
            }
        }
    }
}
