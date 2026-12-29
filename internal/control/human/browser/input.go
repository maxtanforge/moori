package browser

import (
	"errors"
	"net/http"
	"reflect"

	"github.com/maxtanforge/go-frame/http/httperror"
	"github.com/maxtanforge/go-frame/validation"
	"github.com/maxtanforge/go-frame/validation/tags"

	"github.com/maxtanforge/moori/internal/control/httpinput"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func Decode[T any](w http.ResponseWriter, r *http.Request, body *T) bool {
	return decodeBody(w, r, body, 8192)
}

func DecodeTemplate[T any](w http.ResponseWriter, r *http.Request, body *T) bool {
	// The compiler limits decoded Compose to 256 KiB. JSON escaping may expand it sixfold.
	return decodeBody(w, r, body, 2<<20)
}

func decodeBody[T any](w http.ResponseWriter, r *http.Request, body *T, limit int64) bool {
	input, err := httpinput.Decode[T](w, r, limit)
	if err != nil {
		var public *httperror.Error
		if errors.As(err, &public) && public.Status >= 400 && public.Status < 500 {
			WriteErrorEnvelope(w, public.Status, "invalid", public.Message)
		} else {
			WriteError(w, err)
		}
		return false
	}
	*body = input
	return true
}

// Prepare each request schema once. Only request-local values reach Validate.
func FormDecoder[T any](read func(http.ResponseWriter, *http.Request, *T) bool) func(http.ResponseWriter, *http.Request, *T) bool {
	rules, err := tags.Prepare(reflect.TypeFor[T]())
	if err != nil {
		panic(err) // A malformed static DTO is a programming error.
	}
	return func(w http.ResponseWriter, r *http.Request, dst *T) bool {
		if !read(w, r, dst) {
			return false
		}
		if err := rules.Validate(dst, nil); err != nil {
			if errors.Is(err, validation.ErrInvalid) {
				err = storage.ErrInvalid
			}
			WriteError(w, err)
			return false
		}
		return true
	}
}
