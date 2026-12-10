package tn.hadconnect.cnam.config;

import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.ws.soap.security.wss4j2.Wss4jSecurityInterceptor;
import org.springframework.ws.soap.security.wss4j2.callback.SimplePasswordValidationCallbackHandler;

/**
 * WS-Security: every SOAP operation requires a UsernameToken (PasswordText) for the orchestrator's
 * system account. The WSDL GET and /health are not endpoint invocations and stay open.
 */
@Configuration
public class SecurityConfig {

    @Bean
    public Wss4jSecurityInterceptor securityInterceptor(
            @Value("${cnam.ws.username:orchestrator}") String username,
            @Value("${cnam.ws.password:cnam-dev-secret}") String password) {
        SimplePasswordValidationCallbackHandler callback = new SimplePasswordValidationCallbackHandler();
        callback.setUsersMap(Map.of(username, password));

        Wss4jSecurityInterceptor interceptor = new Wss4jSecurityInterceptor();
        interceptor.setValidationActions("UsernameToken");
        interceptor.setValidationCallbackHandler(callback);
        return interceptor;
    }
}
