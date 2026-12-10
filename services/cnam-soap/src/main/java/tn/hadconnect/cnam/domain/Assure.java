package tn.hadconnect.cnam.domain;

import jakarta.persistence.CollectionTable;
import jakarta.persistence.Column;
import jakarta.persistence.ElementCollection;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.Table;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.Set;
import java.util.TreeSet;

/** CNAM insured person. Table {@code assures}; APCI enrolments in {@code assure_apci}. */
@Entity
@Table(name = "assures")
public class Assure {

    @Id
    @Column(length = 11)
    private String matricule;

    @Column(nullable = false)
    private String nom;

    private String prenom;

    @Column(nullable = false)
    private String regime = "CNAM-PUBLIC";

    @Column(name = "droits_valides_jusquau", nullable = false)
    private LocalDate droitsValidesJusquau;

    @ElementCollection(fetch = FetchType.EAGER)
    @CollectionTable(name = "assure_apci", joinColumns = @JoinColumn(name = "matricule"))
    @Column(name = "code_apci", length = 7)
    private Set<String> affectionsApci = new HashSet<>();

    protected Assure() {}

    public Assure(String matricule, String nom, String prenom, LocalDate droitsValidesJusquau, Set<String> affectionsApci) {
        this.matricule = matricule;
        this.nom = nom;
        this.prenom = prenom;
        this.droitsValidesJusquau = droitsValidesJusquau;
        this.affectionsApci = new HashSet<>(affectionsApci);
    }

    /** Rights are valid up to and including {@code droitsValidesJusquau}. */
    public boolean droitsValides(LocalDate today) {
        return !today.isAfter(droitsValidesJusquau);
    }

    public boolean estInscritApci(String codeApci) {
        return codeApci != null && affectionsApci.contains(codeApci);
    }

    public String getMatricule() { return matricule; }
    public String getNom() { return nom; }
    public String getPrenom() { return prenom; }
    public String getRegime() { return regime; }
    public LocalDate getDroitsValidesJusquau() { return droitsValidesJusquau; }
    public Set<String> getAffectionsApci() { return new TreeSet<>(affectionsApci); }
}
