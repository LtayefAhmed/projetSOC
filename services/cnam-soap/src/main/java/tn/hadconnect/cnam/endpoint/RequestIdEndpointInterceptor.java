package tn.hadconnect.cnam.endpoint;

import java.util.Iterator;
import java.util.UUID;
import javax.xml.namespace.QName;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.stereotype.Component;
import org.springframework.ws.FaultAwareWebServiceMessage;
import org.springframework.ws.WebServiceMessage;
import org.springframework.ws.context.MessageContext;
import org.springframework.ws.server.EndpointInterceptor;
import org.springframework.ws.server.endpoint.MethodEndpoint;
import org.springframework.ws.soap.SoapHeader;
import org.springframework.ws.soap.SoapHeaderElement;
import org.springframework.ws.soap.SoapMessage;
import tn.hadconnect.cnam.config.WebServiceConfig;
import tn.hadconnect.cnam.web.RequestIdFilter;

/**
 * Correlation id: reads the {@code <hc:RequestId>} SOAP header (falls back to the HTTP X-Request-ID already
 * in the MDC, else a new UUID), puts it in the MDC as {@code request_id}, echoes it in the response header,
 * and logs one line per SOAP call.
 */
@Component
public class RequestIdEndpointInterceptor implements EndpointInterceptor {

    public static final QName REQUEST_ID = new QName(WebServiceConfig.NAMESPACE, "RequestId");
    private static final String START = RequestIdEndpointInterceptor.class.getName() + ".start";
    private static final Logger log = LoggerFactory.getLogger(RequestIdEndpointInterceptor.class);

    @Override
    public boolean handleRequest(MessageContext ctx, Object endpoint) {
        String id = fromHeader(ctx.getRequest());
        if (id == null) {
            id = MDC.get(RequestIdFilter.MDC_KEY);
        }
        if (id == null || id.isBlank()) {
            id = UUID.randomUUID().toString();
        }
        MDC.put(RequestIdFilter.MDC_KEY, id);
        ctx.setProperty(RequestIdFilter.MDC_KEY, id);
        ctx.setProperty(START, System.nanoTime());
        return true;
    }

    @Override
    public boolean handleResponse(MessageContext ctx, Object endpoint) {
        echo(ctx);
        return true;
    }

    @Override
    public boolean handleFault(MessageContext ctx, Object endpoint) {
        echo(ctx);
        return true;
    }

    @Override
    public void afterCompletion(MessageContext ctx, Object endpoint, Exception ex) {
        String op = endpoint instanceof MethodEndpoint me ? me.getMethod().getName() : String.valueOf(endpoint);
        boolean fault = ctx.hasResponse() && ctx.getResponse() instanceof FaultAwareWebServiceMessage f && f.hasFault();
        Object start = ctx.getProperty(START);
        long ms = start instanceof Long s ? (System.nanoTime() - s) / 1_000_000 : -1;
        log.info("soap {} {} in {} ms", op, fault || ex != null ? "FAULT" : "OK", ms);
        MDC.remove(RequestIdFilter.MDC_KEY);
    }

    private static String fromHeader(WebServiceMessage message) {
        if (message instanceof SoapMessage soap) {
            SoapHeader header = soap.getSoapHeader();
            if (header != null) {
                Iterator<SoapHeaderElement> it = header.examineHeaderElements(REQUEST_ID);
                if (it.hasNext()) {
                    String text = it.next().getText();
                    return text == null || text.isBlank() ? null : text.trim();
                }
            }
        }
        return null;
    }

    private static void echo(MessageContext ctx) {
        Object id = ctx.getProperty(RequestIdFilter.MDC_KEY);
        if (id != null && ctx.hasResponse() && ctx.getResponse() instanceof SoapMessage soap) {
            SoapHeader header = soap.getSoapHeader();
            if (header != null && !header.examineHeaderElements(REQUEST_ID).hasNext()) {
                header.addHeaderElement(REQUEST_ID).setText(id.toString());
            }
        }
    }
}
