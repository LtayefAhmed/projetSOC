package tn.hadconnect.cnam.endpoint;

import tn.hadconnect.cnam.ws.AccordIntrouvableFault;
import tn.hadconnect.cnam.ws.AssureInconnuFault;

/**
 * Business fault carrying a typed XSD detail element (AssureInconnuFault, AccordIntrouvableFault...).
 * Rendered as a SOAP 1.1 Client fault whose {@code <detail>} holds the JAXB-marshalled element.
 */
public class CnamFaultException extends RuntimeException {

    private final transient Object detail;

    public CnamFaultException(String message, Object detail) {
        super(message);
        this.detail = detail;
    }

    public Object getDetail() {
        return detail;
    }

    public static CnamFaultException assureInconnu(String matricule) {
        AssureInconnuFault f = new AssureInconnuFault();
        f.setMatriculeAssure(matricule);
        return new CnamFaultException("AssureInconnu: matricule " + matricule + " inconnu de la CNAM", f);
    }

    public static CnamFaultException accordIntrouvable(String numeroAccord) {
        AccordIntrouvableFault f = new AccordIntrouvableFault();
        f.setNumeroAccord(numeroAccord);
        return new CnamFaultException("AccordIntrouvable: accord " + numeroAccord + " introuvable", f);
    }
}
