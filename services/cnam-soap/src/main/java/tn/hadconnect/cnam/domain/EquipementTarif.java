package tn.hadconnect.cnam.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;

/** Equipment rental tariff (TND / day), loaded from the shared seed. Table {@code equipements}. */
@Entity
@Table(name = "equipements")
public class EquipementTarif {

    @Id
    @Column(length = 32)
    private String code;

    @Column(nullable = false)
    private String libelle;

    @Column(name = "tarif_journalier", nullable = false, precision = 10, scale = 3)
    private BigDecimal tarifJournalier;

    protected EquipementTarif() {}

    public EquipementTarif(String code, String libelle, BigDecimal tarifJournalier) {
        this.code = code;
        this.libelle = libelle;
        this.tarifJournalier = tarifJournalier;
    }

    public String getCode() { return code; }
    public String getLibelle() { return libelle; }
    public BigDecimal getTarifJournalier() { return tarifJournalier; }
}
