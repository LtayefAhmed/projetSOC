package tn.hadconnect.cnam.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.Instant;
import tn.hadconnect.cnam.ws.StatutAccord;
import tn.hadconnect.cnam.ws.TypePrestation;

/** Prior authorisation (accord préalable). Table {@code accords_prealables}. */
@Entity
@Table(name = "accords_prealables")
public class Accord {

    @Id
    @Column(name = "numero_accord", length = 32)
    private String numeroAccord;

    /** Caller-side idempotency key: same reference = same accord. */
    @Column(name = "reference_demande", unique = true, length = 128)
    private String referenceDemande;

    @Column(nullable = false, length = 11)
    private String matricule;

    @Enumerated(EnumType.STRING)
    @Column(name = "type_prestation", nullable = false, length = 20)
    private TypePrestation typePrestation;

    @Column(name = "code_apci", length = 7)
    private String codeApci;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 12)
    private StatutAccord statut;

    @Column(nullable = false)
    private int taux;

    @Column(nullable = false, precision = 14, scale = 3)
    private BigDecimal montant;

    @Column(name = "montant_total", nullable = false, precision = 14, scale = 3)
    private BigDecimal montantTotal;

    @Column(name = "motif_refus")
    private String motifRefus;

    @Column(name = "duree_jours", nullable = false)
    private int dureeJours;

    @Column(name = "date_decision", nullable = false)
    private Instant dateDecision;

    @Column(name = "attestation_hash", nullable = false, length = 64)
    private String attestationHash;

    @Column(name = "attestation_horodatage", nullable = false)
    private Instant attestationHorodatage;

    @Column(name = "attestation_emetteur", nullable = false)
    private String attestationEmetteur;

    @Column(name = "motif_annulation")
    private String motifAnnulation;

    protected Accord() {}

    public Accord(String numeroAccord, String referenceDemande, String matricule, TypePrestation typePrestation,
                  String codeApci, StatutAccord statut, int taux, BigDecimal montant, BigDecimal montantTotal,
                  String motifRefus, int dureeJours, Instant dateDecision) {
        this.numeroAccord = numeroAccord;
        this.referenceDemande = referenceDemande;
        this.matricule = matricule;
        this.typePrestation = typePrestation;
        this.codeApci = codeApci;
        this.statut = statut;
        this.taux = taux;
        this.montant = montant;
        this.montantTotal = montantTotal;
        this.motifRefus = motifRefus;
        this.dureeJours = dureeJours;
        this.dateDecision = dateDecision;
    }

    public void attester(String hash, Instant horodatage, String emetteur) {
        this.attestationHash = hash;
        this.attestationHorodatage = horodatage;
        this.attestationEmetteur = emetteur;
    }

    public void annuler(String motif) {
        this.statut = StatutAccord.ANNULE;
        this.motifAnnulation = motif;
    }

    public String getNumeroAccord() { return numeroAccord; }
    public String getReferenceDemande() { return referenceDemande; }
    public String getMatricule() { return matricule; }
    public TypePrestation getTypePrestation() { return typePrestation; }
    public String getCodeApci() { return codeApci; }
    public StatutAccord getStatut() { return statut; }
    public int getTaux() { return taux; }
    public BigDecimal getMontant() { return montant; }
    public BigDecimal getMontantTotal() { return montantTotal; }
    public String getMotifRefus() { return motifRefus; }
    public int getDureeJours() { return dureeJours; }
    public Instant getDateDecision() { return dateDecision; }
    public String getAttestationHash() { return attestationHash; }
    public Instant getAttestationHorodatage() { return attestationHorodatage; }
    public String getAttestationEmetteur() { return attestationEmetteur; }
    public String getMotifAnnulation() { return motifAnnulation; }
}
