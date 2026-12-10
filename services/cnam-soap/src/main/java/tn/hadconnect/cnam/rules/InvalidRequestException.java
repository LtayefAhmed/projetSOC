package tn.hadconnect.cnam.rules;

/** Request is well-formed per XSD but not processable (unknown equipment code...). Mapped to a SOAP Client fault. */
public class InvalidRequestException extends RuntimeException {
    public InvalidRequestException(String message) {
        super(message);
    }
}
