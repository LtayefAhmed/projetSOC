package tn.hadconnect.cnam.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;

/** NGAP-style lettre-clé value (TND). Table {@code actes}: amount = coefficient x valeur. */
@Entity
@Table(name = "actes")
public class LettreCleTarif {

    @Id
    @Column(name = "lettre_cle", length = 4)
    private String lettreCle;

    @Column(nullable = false)
    private String libelle;

    @Column(nullable = false, precision = 10, scale = 3)
    private BigDecimal valeur;

    protected LettreCleTarif() {}

    public LettreCleTarif(String lettreCle, String libelle, BigDecimal valeur) {
        this.lettreCle = lettreCle;
        this.libelle = libelle;
        this.valeur = valeur;
    }

    public String getLettreCle() { return lettreCle; }
    public String getLibelle() { return libelle; }
    public BigDecimal getValeur() { return valeur; }
}
