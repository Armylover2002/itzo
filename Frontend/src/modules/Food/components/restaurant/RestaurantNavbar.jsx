import { useState, useEffect } from "react"
import { useNavigate } from "react-router-dom"
import { Search, Menu, ChevronRight, MapPin, X, Bell } from "lucide-react"
import { restaurantAPI } from "@food/api"
import {
  getCompanyName,
  getAppLogo,
  getAppFavicon,
  updateBrowserFavicon,
  subscribeBusinessSettings,
} from "@common/utils/businessSettings"
import useNotificationInbox from "@food/hooks/useNotificationInbox"

const debugLog = (...args) => { }
const debugWarn = (...args) => { }
const debugError = (...args) => { }

const extractRestaurantPayload = (response) =>
  response?.data?.data?.restaurant ||
  response?.data?.restaurant ||
  response?.data?.data?.user ||
  response?.data?.user ||
  response?.data?.data ||
  null


export default function RestaurantNavbar({
  restaurantName: propRestaurantName,
  location: propLocation,
  showSearch = true,
  showOfflineOnlineTag = true,
  showNotifications = true,
  searchValue: externalSearchValue,
  onSearchChange,
}) {
  const navigate = useNavigate()
  const [isSearchActive, setIsSearchActive] = useState(false)
  const [internalSearchValue, setInternalSearchValue] = useState("")
  const [status, setStatus] = useState("Offline")
  const [restaurantData, setRestaurantData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [companyName, setCompanyName] = useState(() => getCompanyName())
  const [logoUrl, setLogoUrl] = useState(() => getAppLogo('restaurant'))
  const { unreadCount } = useNotificationInbox("restaurant", { limit: 20, pollMs: 5 * 60 * 1000 })
  const [outletTimings, setOutletTimings] = useState(null)
  const [isWithinTimings, setIsWithinTimings] = useState(null)

  // Branding from shared business-settings cache (no network fetch)
  useEffect(() => {
    const apply = () => {
      const restLogo = getAppLogo('restaurant')
      if (restLogo) setLogoUrl(restLogo)
      const restFav = getAppFavicon('restaurant')
      if (restFav) updateBrowserFavicon(restFav)
      setCompanyName(getCompanyName())
    }
    apply()
    return subscribeBusinessSettings(apply)
  }, [])

  // Fetch restaurant data on mount
  useEffect(() => {
    const fetchRestaurantData = async () => {
      try {
        setLoading(true)
        const response = await restaurantAPI.getCurrentRestaurant()
        const data = extractRestaurantPayload(response)
        if (data) {
          setRestaurantData(data)
        }
      } catch (error) {
        // Only log error if it's not a network/timeout error (backend might be down/slow)
        if (error.code !== 'ERR_NETWORK' && error.code !== 'ECONNABORTED' && !error.message?.includes('timeout')) {
          debugError("Error fetching restaurant data:", error)
        }
        // Continue with default values if fetch fails
      } finally {
        setLoading(false)
      }
    }

    fetchRestaurantData()
  }, [])

  // Format full address from location object - using stored data only, no live fetching
  const formatAddress = (location) => {
    if (!location) return ""

    // Priority 1: Use formattedAddress if available (stored address from database)
    if (location.formattedAddress && location.formattedAddress.trim() !== "" && location.formattedAddress !== "Select location") {
      // Check if it's just coordinates (latitude, longitude format)
      const isCoordinates = /^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(location.formattedAddress.trim())
      if (!isCoordinates) {
        return location.formattedAddress.trim()
      }
    }

    // Priority 2: Use address field if available
    if (location.address && location.address.trim() !== "") {
      return location.address.trim()
    }

    // Priority 3: Build from individual components
    const parts = []

    // Add street address (addressLine1 or street)
    if (location.addressLine1) {
      parts.push(location.addressLine1.trim())
    } else if (location.street) {
      parts.push(location.street.trim())
    }

    // Add addressLine2 if available
    if (location.addressLine2) {
      parts.push(location.addressLine2.trim())
    }

    // Add area if available
    if (location.area) {
      parts.push(location.area.trim())
    }

    // Add landmark if available
    if (location.landmark) {
      parts.push(location.landmark.trim())
    }

    // Add city if available and not already in area
    if (location.city) {
      const city = location.city.trim()
      // Only add city if it's not already included in previous parts
      const cityAlreadyIncluded = parts.some(part => part.toLowerCase().includes(city.toLowerCase()))
      if (!cityAlreadyIncluded) {
        parts.push(city)
      }
    }

    // Add state if available
    if (location.state) {
      const state = location.state.trim()
      // Only add state if it's not already included
      const stateAlreadyIncluded = parts.some(part => part.toLowerCase().includes(state.toLowerCase()))
      if (!stateAlreadyIncluded) {
        parts.push(state)
      }
    }

    // Add zipCode/pincode if available
    if (location.zipCode || location.pincode || location.postalCode) {
      const zip = (location.zipCode || location.pincode || location.postalCode).trim()
      parts.push(zip)
    }

    return parts.length > 0 ? parts.join(", ") : ""
  }

  // Get restaurant name (use prop if provided, otherwise use fetched data)
  const restaurantName = propRestaurantName || restaurantData?.name || "Restaurant"

  const [location, setLocation] = useState("")

  // Update location when restaurantData or propLocation changes
  useEffect(() => {
    let newLocation = ""

    // Priority 1: Explicit prop takes highest priority
    if (propLocation && propLocation.trim() !== "") {
      newLocation = propLocation.trim()
    }
    // Priority 2: Check restaurantData location
    else if (restaurantData) {
      debugLog('?? Checking restaurant data for address:', {
        hasLocation: !!restaurantData.location,
        locationKeys: restaurantData.location ? Object.keys(restaurantData.location) : [],
        formattedAddress: restaurantData.location?.formattedAddress,
        address: restaurantData.location?.address,
        directAddress: restaurantData.address,
        fullLocation: restaurantData.location
      })

      if (restaurantData.location) {
        // Use stored formattedAddress first (from database)
        if (restaurantData.location.formattedAddress &&
          restaurantData.location.formattedAddress.trim() !== "" &&
          restaurantData.location.formattedAddress !== "Select location") {
          // Check if it's just coordinates (latitude, longitude format)
          const isCoordinates = /^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(restaurantData.location.formattedAddress.trim())
          if (!isCoordinates) {
            newLocation = restaurantData.location.formattedAddress.trim()
            debugLog('? Using formattedAddress:', newLocation)
          }
        }

        // If formattedAddress is not available or is coordinates, try formatAddress function
        if (!newLocation) {
          const formatted = formatAddress(restaurantData.location)
          if (formatted && formatted.trim() !== "") {
            newLocation = formatted.trim()
            debugLog('? Using formatAddress result:', newLocation)
          }
        }

        // Additional fallback: check if address is directly on location
        if (!newLocation && restaurantData.location.address && restaurantData.location.address.trim() !== "") {
          newLocation = restaurantData.location.address.trim()
          debugLog('? Using location.address:', newLocation)
        }
      }

      // Priority 3: Fallback - check if address is directly on restaurantData (not in location object)
      if (!newLocation && restaurantData.address && restaurantData.address.trim() !== "") {
        newLocation = restaurantData.address.trim()
        debugLog('? Using restaurantData.address:', newLocation)
      }
    }

    setLocation(newLocation)

    // Debug log
    if (newLocation) {
      debugLog('?? Restaurant address displayed:', newLocation)
    } else if (restaurantData) {
      debugLog('?? Restaurant data available but no address found')
    }
  }, [restaurantData, propLocation])

  // Load status from localStorage on mount and listen for changes
  useEffect(() => {
    const updateStatus = () => {
      try {
        const savedStatus = localStorage.getItem('restaurant_online_status')
        if (savedStatus !== null) {
          const isOnline = JSON.parse(savedStatus)
          setStatus(isOnline ? "Online" : "Offline")
        } else {
          // If not stored yet, fallback to backend value (when available).
          const isOnline = Boolean(restaurantData?.isAcceptingOrders)
          setStatus(isOnline ? "Online" : "Offline")
        }
      } catch (error) {
        debugError("Error loading restaurant status:", error)
        const isOnline = Boolean(restaurantData?.isAcceptingOrders)
        setStatus(isOnline ? "Online" : "Offline")
      }
    }

    // Load initial status
    updateStatus()

    // Listen for status changes from RestaurantStatus page
    const handleStatusChange = (event) => {
      const isOnline = event.detail?.isOnline || false
      setStatus(isOnline ? "Online" : "Offline")
    }

    window.addEventListener('restaurantStatusChanged', handleStatusChange)

    return () => {
      window.removeEventListener('restaurantStatusChanged', handleStatusChange)
    }
  }, [restaurantData])

  // Load outlet timings
  useEffect(() => {
    const loadOutletTimings = () => {
      restaurantAPI
        .getOutletTimings()
        .then((res) => {
          const data = res?.data?.data?.outletTimings || res?.data?.outletTimings
          if (data) setOutletTimings(data)
        })
        .catch((error) => {
          // silent error
        })
    }
    loadOutletTimings()
    window.addEventListener("outletTimingsUpdated", loadOutletTimings)
    return () => {
      window.removeEventListener("outletTimingsUpdated", loadOutletTimings)
    }
  }, [])

  // Check if open based on timings
  useEffect(() => {
    const checkIfOpen = () => {
      if (!outletTimings) return

      const now = new Date()
      const currentDayFull = now.toLocaleDateString('en-US', { weekday: 'long' })
      const currentHour = now.getHours()
      const currentMinute = now.getMinutes()
      const currentTimeInMinutes = currentHour * 60 + currentMinute

      const dayData = outletTimings[currentDayFull]
      
      if (!dayData || dayData.isOpen === false) {
        setIsWithinTimings(false)
        return
      }

      const toMinutes = (value) => {
        const [h, m] = String(value || '').split(':').map(Number)
        return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null
      }
      // Check every shift of the day, not just the first one
      const dayShifts = (Array.isArray(dayData.shifts) && dayData.shifts.length
        ? dayData.shifts
        : [{ openingTime: dayData.openingTime, closingTime: dayData.closingTime }]
      ).filter((s) => toMinutes(s?.openingTime) !== null && toMinutes(s?.closingTime) !== null)

      if (!dayShifts.length) {
        setIsWithinTimings(false)
        return
      }

      const isWithin = dayShifts.some((s) => {
        const open = toMinutes(s.openingTime)
        const close = toMinutes(s.closingTime)
        if (close > open) return currentTimeInMinutes >= open && currentTimeInMinutes <= close
        return currentTimeInMinutes >= open || currentTimeInMinutes <= close
      })

      setIsWithinTimings(isWithin)
    }

    checkIfOpen()
    const interval = setInterval(checkIfOpen, 60000)
    return () => clearInterval(interval)
  }, [outletTimings])

  const displayStatus = (status === "Online" && isWithinTimings !== false) ? "Online" : "Offline"

  const searchValue = externalSearchValue !== undefined ? externalSearchValue : internalSearchValue;

  const handleStatusClick = () => {
    navigate("/restaurant/status")
  }

  const handleSearchClick = () => {
    setIsSearchActive(true)
  }

  const handleSearchClose = () => {
    setIsSearchActive(false)
    if (onSearchChange) {
      onSearchChange("")
    } else {
      setInternalSearchValue("")
    }
  }

  const handleSearchChange = (e) => {
    if (onSearchChange) {
      onSearchChange(e.target.value)
    } else {
      setInternalSearchValue(e.target.value)
    }
  }

  const handleMenuClick = () => {
    navigate("/restaurant/explore")
  }

  const handleNotificationsClick = () => {
    navigate("/restaurant/notifications")
  }

  // Show search input when search is active
  if (isSearchActive) {
    return (
      <div className="w-full bg-white border-b border-gray-200 px-4 py-3 flex items-center gap-3">
        {/* Search Input */}
        <div className="flex-1 relative">
          <input
            type="text"
            value={searchValue}
            onChange={handleSearchChange}
            placeholder="Search by order ID"
            className="w-full px-4 py-2 text-gray-900 placeholder-gray-500 focus:outline-none"
            autoFocus
          />
        </div>

        {/* Close Button */}
        <button
          onClick={handleSearchClose}
          className="w-6 h-6 bg-black rounded-full flex items-center justify-center shrink-0"
          aria-label="Close search"
        >
          <X className="w-3 h-3 text-white" />
        </button>
      </div>
    )
  }

  return (
    <div className="w-full bg-[var(--rt-primary)] text-white rounded-b-[24px] shadow-lg shadow-black/10 px-4 pt-3 pb-4 flex items-center justify-between">
      {/* Left Side - Restaurant Info */}
      <div className="flex-1 min-w-0 pr-4 flex items-center gap-3">
        {logoUrl && (
          <img src={logoUrl} alt="Logo" className="h-10 w-10 object-contain rounded-xl bg-white p-0.5 shrink-0" />
        )}
        <div className="min-w-0">
          {/* Restaurant Name & Company */}
          <div className="flex items-baseline gap-1.5 min-w-0">
            <h1 className="text-[15px] font-bold text-white truncate">
              {loading ? "Loading..." : (restaurantName || "Restaurant")}
            </h1>

          </div>
          {!loading && location && location.trim() !== "" && (
            <div className="flex items-center gap-1 mt-0.5 opacity-80">
              <MapPin className="w-2.5 h-2.5 text-white/80 shrink-0" />
              <p className="text-[10px] text-white/80 truncate font-medium" title={location}>
                {location}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Right Side - Interactive Elements */}
      <div className="flex items-center">
        {/* Offline/Online Status Tag */}
        {showOfflineOnlineTag && (
          <button
            onClick={handleStatusClick}
            className="flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-white shadow-sm hover:opacity-90 transition-all"
          >
            <span className={`w-2 h-2 rounded-full ${displayStatus === "Online" ? "bg-[#22C55E]" : "bg-gray-400"}`}></span>
            <span className={`text-sm font-semibold ${displayStatus === "Online" ? "text-[#15803D]" : "text-gray-600"}`}>
              {displayStatus}
            </span>
            <ChevronRight className="w-4 h-4 text-gray-400" />
          </button>
        )}

        {/* Search Icon */}
        {showSearch && (
          <button
            onClick={handleSearchClick}
            className="w-9 h-9 ml-1.5 flex items-center justify-center bg-white/20 hover:bg-white/30 rounded-full transition-colors"
            aria-label="Search"
          >
            <Search className="w-[18px] h-[18px] text-white" />
          </button>
        )}

        {/* Notifications Icon */}
        {showNotifications && (
          <button
            onClick={handleNotificationsClick}
            className="relative w-9 h-9 ml-1.5 flex items-center justify-center bg-white/20 hover:bg-white/30 rounded-full transition-colors"
            aria-label="Notifications"
          >
            <Bell className="w-[18px] h-[18px] text-white" />
            {unreadCount > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-[#FACC15] border border-white" />
            )}
          </button>
        )}

        {/* Hamburger Menu Icon */}
        <button
          onClick={handleMenuClick}
          className="w-9 h-9 ml-1.5 flex items-center justify-center bg-white/20 hover:bg-white/30 rounded-full transition-colors"
          aria-label="Menu"
        >
          <Menu className="w-[18px] h-[18px] text-white" />
        </button>
      </div>
    </div>
  )
}

