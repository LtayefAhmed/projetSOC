package tn.hadconnect.cnam.attestation;

import java.time.Instant;

/** Certified attestation: SHA-256 (hex) of the canonical decision, its timestamp and issuer. */
public record AttestationData(String hash, Instant horodatage, String emetteur) {}
