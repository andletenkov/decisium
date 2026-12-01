@bug:159 @url:http://127.0.0.1:4791/disabled.html
Feature: A disabled field is not filled

  Scenario: Fill a disabled field
    Then the Edit Field should be disabled
    When I try to enter "hello" in the Edit Field
    Then the Edit Field should not be "hello"
