package account

import (
	"net/http"

	"github.com/maxtanforge/go-frame/concurrency"
	"golang.org/x/time/rate"

	"github.com/maxtanforge/moori/internal/control/human/browser"
)

type handler struct {
	service         *Service
	passwordRate    *rate.Limiter
	passwordWorkers *concurrency.Limiter
}

func Mount(mux *http.ServeMux, store Repository, localExecution bool, localMessage string) {
	workers, err := concurrency.NewBoundedLimiter(1, 0)
	if err != nil {
		panic(err)
	}
	h := &handler{
		passwordRate: rate.NewLimiter(2, 8), passwordWorkers: workers,
		service: &Service{Repository: store, localExecution: localExecution, localMessage: localMessage},
	}
	mux.HandleFunc("GET /api/v1/auth/setup", browser.Guard(h.setupStatus))
	mux.HandleFunc("POST /api/v1/auth/setup", browser.Guard(h.setup))
	mux.HandleFunc("POST /api/v1/auth/account", browser.Guard(h.account))
	mux.HandleFunc("POST /api/v1/auth/login", browser.Guard(h.login))
	mux.HandleFunc("GET /api/v1/auth/me", browser.Guard(h.me))
	mux.HandleFunc("POST /api/v1/auth/logout", browser.Guard(h.logout))
	mux.HandleFunc("POST /api/v1/auth/password", browser.Guard(h.password))
	h.mountUsers(mux)
}

func (h *handler) mountUsers(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/users", browser.Guard(h.listUsers))
	mux.HandleFunc("POST /api/v1/users", browser.Guard(h.createUser))
	mux.HandleFunc("POST /api/v1/users/{user}/password", browser.Guard(h.resetUserPassword))
}
