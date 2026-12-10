package tn.hadconnect.cnam.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** APCI catalogue (affection prise en charge intégralement). Table {@code affections_apci}. */
@Entity
@Table(name = "affections_apci")
public class AffectionApci {

    @Id
    @Column(length = 7)
    private String code;

    @Column(nullable = false)
    private String libelle;

    protected AffectionApci() {}

    public AffectionApci(String code, String libelle) {
        this.code = code;
        this.libelle = libelle;
    }

    public String getCode() { return code; }
    public String getLibelle() { return libelle; }
}
