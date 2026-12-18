package services

import (
	"reflect"
	"testing"

	"github.com/noatgnu/cupcake-webgui/cupcake-wails/backend/models"
)

func commandsOf(plan []ManagementInvocation) [][]string {
	out := make([][]string, 0, len(plan))
	for _, step := range plan {
		out = append(out, append([]string{step.Command}, step.Args...))
	}
	return out
}

func TestOntologyLoadPlanRunsOneCommandPerChosenType(t *testing.T) {
	plan, err := OntologyLoadPlan(models.LoadOntologiesOptions{NoLimit: true, Types: []string{"ncbi", "species", "mondo", "ncbi"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{"load_ontologies", "--ontology=ncbi", "--no-limit"},
		{"load_species"},
		{"load_ontologies", "--ontology=mondo", "--no-limit"},
	}
	if got := commandsOf(plan); !reflect.DeepEqual(got, want) {
		t.Fatalf("plan = %v, want %v", got, want)
	}
}

func TestOntologyLoadPlanWithoutTypes(t *testing.T) {
	plan, _ := OntologyLoadPlan(models.LoadOntologiesOptions{Limit: 50}, false)
	if got := commandsOf(plan); !reflect.DeepEqual(got, [][]string{{"load_ontologies", "--limit=50"}}) {
		t.Fatalf("plan = %v", got)
	}
	everything, _ := OntologyLoadPlan(models.LoadOntologiesOptions{}, true)
	got := commandsOf(everything)
	want := [][]string{
		{"load_ontologies"},
		{"load_species"},
		{"load_tissue"},
		{"load_human_disease"},
		{"load_subcellular_location"},
		{"load_ms_term"},
		{"load_ms_mod"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("plan = %v, want %v", got, want)
	}
}

func TestOntologyLoadPlanRejectsUnknownTypes(t *testing.T) {
	if _, err := OntologyLoadPlan(models.LoadOntologiesOptions{Types: []string{"go"}}, true); err == nil {
		t.Fatal("an unknown type should be rejected")
	}
}

func TestOntologyLoadPlanFromSnapshot(t *testing.T) {
	plan, err := OntologyLoadPlan(models.LoadOntologiesOptions{Source: OntologySourceSnapshot, NoLimit: true, Types: []string{"psims", "ncbi", "species", "psims"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{{"import_mobile_snapshot", "--dataset", "ontology", "--table", "psi_ms", "--table", "ncbi_taxonomy", "--table", "species"}}
	if got := commandsOf(plan); !reflect.DeepEqual(got, want) {
		t.Fatalf("plan = %v, want %v", got, want)
	}
	everything, _ := OntologyLoadPlan(models.LoadOntologiesOptions{Source: OntologySourceSnapshot}, true)
	if got := commandsOf(everything); !reflect.DeepEqual(got, [][]string{{"import_mobile_snapshot", "--dataset", "ontology"}}) {
		t.Fatalf("plan = %v", got)
	}
	if _, err := OntologyLoadPlan(models.LoadOntologiesOptions{Source: OntologySourceSnapshot, Types: []string{"go"}}, true); err == nil {
		t.Fatal("an unknown type should be rejected")
	}
}

func TestEverySourceTypeHasASnapshotTable(t *testing.T) {
	for key := range oboOntologies {
		if _, ok := snapshotTables[key]; !ok {
			t.Errorf("%s has no snapshot table", key)
		}
	}
	for key := range separateLoaders {
		if _, ok := snapshotTables[key]; !ok {
			t.Errorf("%s has no snapshot table", key)
		}
	}
}
